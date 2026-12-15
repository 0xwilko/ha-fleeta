"""Event video for the FLEETA Car card.

FLEETA hands out a five-minute download link for each camera's clip of an
event. The link is signed to download, so a page cannot play it. Home
Assistant fetches the clip once, makes it playable in any browser (clipfix),
keeps it for a while in a temporary folder, and plays it to the card from its
own address (with seeking). Each clip is
only fetched from FLEETA once while it is kept, because every link FLEETA
issues counts against the account's monthly video allowance.

Only the websocket command fetches from FLEETA. The playback address only
serves a clip that is already kept, so a stray request never spends quota.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import timedelta
import hashlib
from pathlib import Path
import re
import shutil
import tempfile
import time
from typing import TYPE_CHECKING, Any

from aiohttp import web
import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.components.http.auth import async_sign_path
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv, entity_registry as er

from . import clipfix, validate
from .api import FleetaAuthError, FleetaError, FleetaForbiddenError, FleetaRateLimitError
from .const import DOMAIN, LOGGER

if TYPE_CHECKING:
    from .coordinator import FleetaCoordinator

VIDEO_URL = f"/api/{DOMAIN}/event_video"
CHANNELS = ("front", "rear", "interior", "option")
# A kept clip is dropped this long after it was last played.
KEEP_SECONDS = 30 * 60
# At most this many clips are kept at once (oldest dropped first).
MAX_CLIPS = 6
# How long the card's play and save addresses work.
LINK_LIFETIME = timedelta(minutes=30)

_STORE = f"{DOMAIN}_clips"
_REGISTERED = f"{DOMAIN}_video_api"
_KEY = re.compile(r"^[0-9a-f]{32}$")
_NAME = re.compile(r"^[A-Za-z0-9_\-]{1,80}$")


@dataclass
class Clip:
    """A clip kept on disk."""

    path: Path
    size: int
    name: str
    used: float
    how: str = clipfix.ORIGINAL


def _clip_key(event_id: str, channel: str) -> str:
    return hashlib.sha256(f"{event_id}|{channel}".encode()).hexdigest()[:32]


def _keep(folder: Path, path: Path, data: bytes) -> tuple[str, int]:
    """Save the clip, made playable in any browser (see clipfix). Runs in the executor."""
    folder.mkdir(parents=True, exist_ok=True)
    raw = path.with_suffix(".orig")
    tmp = path.with_suffix(".part")
    raw.write_bytes(data)
    try:
        how = clipfix.prepare(raw, tmp)
        tmp.replace(path)
    finally:
        raw.unlink(missing_ok=True)
        tmp.unlink(missing_ok=True)
    return how, path.stat().st_size


def _remove(paths: list[Path]) -> None:
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def _reset(folder: Path) -> None:
    shutil.rmtree(folder, ignore_errors=True)


class FleetaClips:
    """The clips kept for playback."""

    def __init__(self, hass: HomeAssistant, folder: Path | None = None) -> None:
        self.hass = hass
        self.folder = folder or Path(tempfile.gettempdir()) / f"{DOMAIN}_clips"
        self._clips: dict[str, Clip] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        # Clips left from before a restart are cleared before the first new one is kept.
        self._cleared = False
        self.view_added = False

    def get(self, key: str) -> Clip | None:
        """A kept clip, marked as just used; None if it has gone."""
        clip = self._clips.get(key)
        if clip is None:
            return None
        if time.monotonic() - clip.used > KEEP_SECONDS or not clip.path.is_file():
            self._clips.pop(key, None)
            return None
        clip.used = time.monotonic()
        return clip

    async def async_fetch(
        self, coordinator: FleetaCoordinator, event_id: str, channel: str, name: str | None
    ) -> tuple[str, Clip]:
        """Return the kept clip, fetching it from FLEETA if it is not kept yet."""
        key = _clip_key(event_id, channel)
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            clip = self.get(key)
            if clip is None:
                data = await coordinator.api.get_event_video(event_id, channel)
                if not self._cleared:
                    await self.hass.async_add_executor_job(_reset, self.folder)
                    self._cleared = True
                path = self.folder / f"{key}.mp4"
                how, size = await self.hass.async_add_executor_job(_keep, self.folder, path, data)
                clip = Clip(path=path, size=size, name=name or "dashcam-event", used=time.monotonic(), how=how)
                self._clips[key] = clip
                await self._async_tidy(keep=key)
            elif name:
                clip.name = name
        self._locks.pop(key, None)
        return key, clip

    async def _async_tidy(self, keep: str) -> None:
        """Drop clips that are old, and the oldest beyond the limit."""
        now = time.monotonic()
        gone = [k for k, c in self._clips.items() if k != keep and now - c.used > KEEP_SECONDS]
        rest = sorted((k for k in self._clips if k != keep and k not in gone), key=lambda k: self._clips[k].used)
        gone += rest[: max(0, len(self._clips) - len(gone) - MAX_CLIPS)]
        paths = [self._clips.pop(k).path for k in gone]
        if paths:
            await self.hass.async_add_executor_job(_remove, paths)


def _message(err: FleetaError) -> str:
    """Plain words for why FLEETA did not hand over a clip."""
    code = err.code or ""
    if isinstance(err, FleetaRateLimitError):
        return "This month's FLEETA API allowance is used up." if err.monthly_limit else "FLEETA is busy. Try again in a minute."
    if isinstance(err, FleetaAuthError):
        return "FLEETA did not accept the API key."
    if isinstance(err, FleetaForbiddenError):
        if code == "quota_exceeded":
            return "This month's FLEETA video allowance is used up."
        if code == "camera_limit_exceeded":
            return "Your FLEETA plan does not cover video from this dashcam."
        return "The FLEETA API key is not allowed to fetch video. It needs the video:read permission."
    if err.status == 404 or code == "video_not_available":
        return "FLEETA has no video from this camera for this event."
    return "FLEETA did not send the video. Try again shortly."


def _coordinator(hass: HomeAssistant, entity_id: str) -> FleetaCoordinator | None:
    entry = er.async_get(hass).async_get(entity_id)
    if (
        entry is None
        or entry.platform != DOMAIN
        or entry.domain != "device_tracker"
        or not (entry.unique_id or "").endswith("_tracker")
        or not entry.config_entry_id
    ):
        return None
    config_entry = hass.config_entries.async_get_entry(entry.config_entry_id)
    coordinator = getattr(config_entry, "runtime_data", None) if config_entry else None
    return coordinator if getattr(coordinator, "api", None) is not None else None


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/event_video",
        vol.Required("entity_id"): cv.entity_id,
        vol.Required("event_id"): str,
        vol.Optional("channel", default="front"): vol.In(CHANNELS),
        vol.Optional("name"): str,
    }
)
@websocket_api.async_response
async def _ws_event_video(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Give the card addresses to play and save one camera's clip of an event."""
    entity_id: str = msg["entity_id"]
    if not connection.user.permissions.check_entity(entity_id, POLICY_READ):
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Not allowed")
        return
    coordinator = _coordinator(hass, entity_id)
    if coordinator is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "Not a FLEETA car")
        return
    event_id = validate.identifier(msg["event_id"])
    if event_id is None:
        connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, "Not a FLEETA event")
        return
    channel: str = msg["channel"]
    name = msg.get("name")
    name = name if isinstance(name, str) and _NAME.fullmatch(name) else None
    store: FleetaClips = hass.data[_STORE]
    _async_register_view(hass, store)
    try:
        key, clip = await store.async_fetch(coordinator, event_id, channel, name)
    except FleetaError as err:
        connection.send_error(msg["id"], "fleeta_video", _message(err))
        return
    except Exception:  # noqa: BLE001 - playback is an extra; report, never crash
        LOGGER.exception("FLEETA event video could not be fetched")
        connection.send_error(msg["id"], "fleeta_video", "The video could not be fetched.")
        return
    path = f"{VIDEO_URL}/{key}"
    sign = {"refresh_token_id": connection.refresh_token_id}
    connection.send_result(
        msg["id"],
        {
            "url": async_sign_path(hass, path, LINK_LIFETIME, **sign),
            "download_url": async_sign_path(hass, f"{path}?download=1", LINK_LIFETIME, **sign),
            "channel": channel,
            "size": clip.size,
            # The clip arrived damaged and was rebuilt from the frames in it.
            "repaired": clip.how == clipfix.REPAIRED,
        },
    )


class FleetaEventVideoView(HomeAssistantView):
    """Plays a kept clip to the card, with seeking (HTTP range requests)."""

    url = VIDEO_URL + "/{clip}"
    name = f"api:{DOMAIN}:event_video"
    requires_auth = True

    def __init__(self, store: FleetaClips) -> None:
        self._store = store

    async def get(self, request: web.Request, clip: str) -> web.StreamResponse:
        """Send the clip."""
        return self._serve(request, clip)

    async def head(self, request: web.Request, clip: str) -> web.StreamResponse:
        """Send the clip's headers."""
        return self._serve(request, clip)

    def _serve(self, request: web.Request, key: str) -> web.StreamResponse:
        item = self._store.get(key) if _KEY.fullmatch(key) else None
        if item is None:
            return web.Response(status=404, text="This video has expired. Tap Play again.")
        how = "attachment" if request.query.get("download") == "1" else "inline"
        return web.FileResponse(
            item.path,
            headers={
                "Content-Type": "video/mp4",
                "Content-Disposition": f'{how}; filename="{item.name}.mp4"',
                "Cache-Control": "private, max-age=1800",
                "X-Content-Type-Options": "nosniff",
            },
        )


def async_register_video_api(hass: HomeAssistant) -> None:
    """Register the card's video command and playback address once."""
    if hass.data.get(_REGISTERED):
        return
    hass.data[_REGISTERED] = True
    store = FleetaClips(hass)
    hass.data[_STORE] = store
    websocket_api.async_register_command(hass, _ws_event_video)
    _async_register_view(hass, store)


def _async_register_view(hass: HomeAssistant, store: FleetaClips) -> None:
    """Add the playback address once Home Assistant's web server is there."""
    if store.view_added or getattr(hass, "http", None) is None:
        return
    hass.http.register_view(FleetaEventVideoView(store))
    store.view_added = True
