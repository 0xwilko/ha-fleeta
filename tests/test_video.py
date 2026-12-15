"""Tests for event video: fetched once from FLEETA, then played from Home Assistant."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant_custom_component.typing import ClientSessionGenerator, WebSocketGenerator

from custom_components.fleeta import validate, video as video_mod
from custom_components.fleeta.const import API_BASE_URL

TRACKER = "device_tracker.bmw_x5_50e"
EVENT = "evt_0001"
VIDEO_PATH = f"/v1/events/{EVENT}/video"
CLIP_URL = "https://media.example-cdn.com/clips/evt_0001_rear.mp4?sig=abc"
CLIP = b"\x00\x00\x00\x18ftypmp42" + bytes(range(256)) * 40


@pytest.fixture(autouse=True)
def _clip_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep test clips in the test's own folder."""
    monkeypatch.setattr(video_mod.tempfile, "gettempdir", lambda: str(tmp_path))


def _video_answer(url: str = CLIP_URL) -> dict[str, Any]:
    return {"data": {"eventId": EVENT, "channel": "rear", "url": url, "expiresAt": "2026-11-21T15:05:00Z"}}


def _issued(aioclient_mock: AiohttpClientMocker) -> int:
    return len([c for c in aioclient_mock.mock_calls if c[1].path == VIDEO_PATH])


async def _ask(ws, **extra: Any) -> dict[str, Any]:
    await ws.send_json_auto_id({"type": "fleeta/event_video", "entity_id": TRACKER, "event_id": EVENT, "channel": "rear", **extra})
    return await ws.receive_json()


async def test_clip_is_fetched_once_and_played(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
    hass_client_no_auth: ClientSessionGenerator,
) -> None:
    """The clip is fetched from FLEETA once, then played (with seeking) from Home Assistant's address."""
    aioclient_mock.get(f"{API_BASE_URL}{VIDEO_PATH}", json=_video_answer())
    aioclient_mock.get(CLIP_URL, content=CLIP, headers={"Content-Type": "application/octet-stream"})
    ws = await hass_ws_client(hass)

    msg = await _ask(ws, name="dashcam-2026-11-21_1500-rear")
    assert msg["success"], msg
    result = msg["result"]
    assert result["url"].startswith("/api/fleeta/event_video/") and "authSig=" in result["url"]
    assert "download=1" in result["download_url"]
    assert result["size"] == len(CLIP)
    assert result["channel"] == "rear"

    # Asking again does not spend another clip of FLEETA's allowance.
    again = await _ask(ws)
    assert again["success"]
    assert _issued(aioclient_mock) == 1
    calls = [c for c in aioclient_mock.mock_calls if c[1].path == VIDEO_PATH]
    assert calls[0][1].query.get("channel") == "rear"

    client = await hass_client_no_auth()
    resp = await client.get(result["url"])
    assert resp.status == 200
    assert resp.headers["Content-Type"] == "video/mp4"
    assert resp.headers["Content-Disposition"].startswith("inline")
    assert await resp.read() == CLIP

    # Seeking: a byte range comes back as 206.
    resp = await client.get(result["url"], headers={"Range": "bytes=100-199"})
    assert resp.status == 206
    assert await resp.read() == CLIP[100:200]
    assert resp.headers["Content-Range"] == f"bytes 100-199/{len(CLIP)}"

    resp = await client.get(result["download_url"])
    assert resp.status == 200
    assert resp.headers["Content-Disposition"] == 'attachment; filename="dashcam-2026-11-21_1500-rear.mp4"'


async def test_playback_needs_a_signed_address(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
    hass_client_no_auth: ClientSessionGenerator,
    hass_client: ClientSessionGenerator,
) -> None:
    """Without the signature the clip is refused; an unknown clip is not found and never fetched."""
    aioclient_mock.get(f"{API_BASE_URL}{VIDEO_PATH}", json=_video_answer())
    aioclient_mock.get(CLIP_URL, content=CLIP)
    ws = await hass_ws_client(hass)
    msg = await _ask(ws)
    path = msg["result"]["url"].split("?")[0]

    resp = await (await hass_client_no_auth()).get(path)
    assert resp.status == 401

    client = await hass_client()
    resp = await client.get("/api/fleeta/event_video/" + "0" * 32)
    assert resp.status == 404
    resp = await client.get("/api/fleeta/event_video/../../etc")
    assert resp.status == 404
    assert _issued(aioclient_mock) == 1


@pytest.mark.parametrize(
    ("status", "code", "words"),
    [
        (404, "video_not_available", "no video from this camera"),
        (403, "quota_exceeded", "video allowance is used up"),
        (403, "camera_limit_exceeded", "does not cover video"),
        (403, "insufficient_scope", "video:read"),
        (429, "monthly_limit_exceeded", "API allowance is used up"),
        (500, "error", "Try again shortly"),
    ],
)
async def test_fleeta_refusals_in_plain_words(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
    status: int,
    code: str,
    words: str,
) -> None:
    """When FLEETA will not hand over a clip, the card is told why in plain words."""
    aioclient_mock.get(f"{API_BASE_URL}{VIDEO_PATH}", status=status, json={"status": status, "code": code, "detail": "no"})
    ws = await hass_ws_client(hass)
    msg = await _ask(ws)
    assert not msg["success"]
    assert msg["error"]["code"] == "fleeta_video"
    assert words in msg["error"]["message"]


async def test_bad_downloads_are_refused(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A download that is not an MP4, or a link to a local address, is not kept."""
    aioclient_mock.get(f"{API_BASE_URL}{VIDEO_PATH}", json=_video_answer())
    aioclient_mock.get(CLIP_URL, content=b"<html>not a video</html>")
    ws = await hass_ws_client(hass)
    msg = await _ask(ws)
    assert not msg["success"]
    assert "Try again" in msg["error"]["message"]

    aioclient_mock.clear_requests()
    aioclient_mock.get(f"{API_BASE_URL}{VIDEO_PATH}", json=_video_answer("https://192.168.1.10/clip.mp4"))
    msg = await _ask(ws)
    assert not msg["success"]
    assert not [c for c in aioclient_mock.mock_calls if c[1].host == "192.168.1.10"]


async def test_requests_are_checked(
    hass: HomeAssistant, setup_integration: MockConfigEntry, aioclient_mock: AiohttpClientMocker, hass_ws_client: WebSocketGenerator
) -> None:
    """Unknown cars, bad event ids and channels are refused before FLEETA is asked."""
    ws = await hass_ws_client(hass)
    await ws.send_json_auto_id({"type": "fleeta/event_video", "entity_id": "device_tracker.someone_else", "event_id": EVENT})
    assert not (await ws.receive_json())["success"]
    await ws.send_json_auto_id({"type": "fleeta/event_video", "entity_id": TRACKER, "event_id": "evt 1; drop"})
    assert not (await ws.receive_json())["success"]
    await ws.send_json_auto_id({"type": "fleeta/event_video", "entity_id": TRACKER, "event_id": EVENT, "channel": "../../etc"})
    assert not (await ws.receive_json())["success"]
    assert _issued(aioclient_mock) == 0


def test_video_type() -> None:
    """Only real MP4 clips are accepted."""
    assert validate.video_type(CLIP) == "video/mp4"
    assert validate.video_type(b"\xff\xd8\xff\xe0" + b"\x00" * 20) is None
    assert validate.video_type(b"short") is None
    assert validate.video_type("text") is None


async def test_old_clips_are_dropped(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Only a few clips are kept; the oldest goes first and its file is deleted."""
    monkeypatch.setattr(video_mod, "MAX_CLIPS", 2)
    for n in (1, 2, 3):
        aioclient_mock.get(f"{API_BASE_URL}/v1/events/evt_{n}/video", json=_video_answer(f"https://media.example-cdn.com/clips/{n}.mp4"))
        aioclient_mock.get(f"https://media.example-cdn.com/clips/{n}.mp4", content=CLIP)
    ws = await hass_ws_client(hass)
    for n in (1, 2, 3):
        await ws.send_json_auto_id({"type": "fleeta/event_video", "entity_id": TRACKER, "event_id": f"evt_{n}"})
        assert (await ws.receive_json())["success"]
    folder = tmp_path / "fleeta_clips"
    assert len(list(folder.glob("*.mp4"))) == 2
    store = hass.data["fleeta_clips"]
    assert store.get(video_mod._clip_key("evt_1", "front")) is None
    assert store.get(video_mod._clip_key("evt_3", "front")) is not None
