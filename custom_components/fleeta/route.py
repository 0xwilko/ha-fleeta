"""The car's route for the FLEETA Car card's map.

The route comes from FLEETA's own GPS track of each trip, a point every few
seconds, so it follows the roads. Where FLEETA has no track (a plan with no
trip history, or a drive still being uploaded), the positions Home Assistant
recorded fill in.

Two points far apart with time between them are a gap: the camera was offline,
or only the every-few-minutes positions are known. A gap is "guessed". With
road guessing switched on it follows the most likely road, from a free
OpenStreetMap routing service; otherwise it is a straight line. The card marks
guessed parts so they are never mistaken for the real track.

FLEETA tracks are read once per finished trip and kept in memory. A trip that
has not finished is read again only after the car has reported a newer
position, and not more than every few minutes, so watching the map uses very
few of the monthly API calls. A call that fails is not tried again for a while.
Every call made here is added to the count the integration paces itself by.

Road guessing stops as soon as its switch is turned off or the integration is
unloaded. All FLEETA entries share one request-a-second limit for the routing
service, and it is left alone for a while if it refuses or keeps failing.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from functools import partial
import json
import math
import time
from typing import TYPE_CHECKING, Any

import aiohttp
import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, State
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.loader import async_get_integration
from homeassistant.util import dt as dt_util

from . import validate
from .api import (
    FleetaAuthError,
    FleetaError,
    FleetaForbiddenError,
    FleetaRateLimitError,
    _read_limited,
)
from .const import DOMAIN, LOGGER, PLAN_GPS_DAYS, ROUTING_HOST, ROUTING_URL

if TYPE_CHECKING:
    from .coordinator import FleetaCoordinator

# The card asks for one day at most (midnight to midnight), plus a little.
MAX_SPAN = timedelta(hours=26)
# Points asked of FLEETA per trip (its maximum). Longer tracks come back evenly thinned.
TRACK_POINTS = 1000
# Kept in memory: tracks of this many trips, and this many trip lists.
TRACK_CACHE = 200
TRIPS_CACHE = 40
# An unfinished trip or today's trip list is read again at most this often, and only after the car moved.
REFRESH_MIN = timedelta(minutes=10)
# A past day's trip list is kept this long (a trip still open then may finish later).
PAST_TTL = timedelta(hours=12)
# A trip with no end time or duration that began longer ago than this was never closed by FLEETA.
OPEN_TRIP_MAX = timedelta(hours=36)
# After a failed FLEETA call: try again after this long, or much later if the key, plan or allowance refused it.
FAIL_RETRY = timedelta(minutes=30)
REFUSED_RETRY = timedelta(hours=6)
FAIL_CACHE = 100
# Stop reading tracks when this share of the monthly allowance is used.
ALLOWANCE_GUARD = 0.95
# Points further apart than GAP_METRES with more than GAP_SECONDS between them, or
# further apart than JUMP_METRES at any time, leave a gap that is guessed.
GAP_SECONDS = 150
GAP_METRES = 400
JUMP_METRES = 1000
# Positions Home Assistant saved are minutes apart, so two of them further apart than this are a gap too.
RECORDED_GAP_METRES = 200
# A jump faster than this is a GPS glitch and is left out.
MAX_PLAUSIBLE_KMH = 250.0
# Road guessing limits: gaps waiting to be guessed, longest gap, results kept, a failed guess is retried after an hour.
# Gaps are guessed in the background (one a second), so the map shows straight lines first, then roads.
MAX_QUEUE = 300
MAX_GUESS_KM = 150.0
ROAD_CACHE = 300
ROAD_FAIL_TTL = 3600.0
ROAD_TIMEOUT = 10
ROAD_MAX_BYTES = 2_000_000
# A road's points are thinned to at least this far apart, and to at most this many.
ROAD_MIN_STEP = 8.0
ROAD_MAX_POINTS = 1500
ROAD_MAX_COORDS = 50_000
# FOSSGIS fair use: at most one request a second, shared by every FLEETA entry.
ROAD_MIN_GAP = 1.1
# If the routing service refuses (429/503) or fails this many times in a row, leave it alone for a while.
ROAD_FAILS_IN_ROW = 3
ROAD_PAUSE = 900.0
ROAD_PAUSE_MAX = 3600.0
# Home Assistant keeps 10 days of history unless changed.
DEFAULT_HISTORY_DAYS = 10

type Point = tuple[float, float, float]  # (unix seconds, latitude, longitude)


@dataclass
class _Track:
    points: list[Point]
    fetched: datetime
    position_time: datetime | None
    finished: bool


@dataclass
class _Trips:
    trips: list[dict[str, Any]]
    fetched: datetime
    position_time: datetime | None


@dataclass
class _RoadGate:
    """The routing service's request-a-second limit and pause, shared by every FLEETA entry."""

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    last: float = 0.0
    pause_until: float = 0.0
    fails: int = 0

    @property
    def paused(self) -> bool:
        return time.monotonic() < self.pause_until

    def pause(self, seconds: float) -> None:
        self.pause_until = max(self.pause_until, time.monotonic() + max(ROAD_PAUSE, min(seconds, ROAD_PAUSE_MAX)))
        self.fails = 0


def _road_gate(hass: HomeAssistant) -> _RoadGate:
    gate = hass.data.get(f"{DOMAIN}_road_gate")
    if not isinstance(gate, _RoadGate):
        gate = hass.data[f"{DOMAIN}_road_gate"] = _RoadGate()
    return gate


def _trip_end(trip: dict[str, Any], now: datetime) -> tuple[datetime, bool]:
    """When a trip ended (now while it may still be going), and whether it has finished.

    FLEETA sometimes leaves the end time empty; the start plus the duration is
    used then. With neither, a recent trip may still be going, and an old one
    was never closed by FLEETA.
    """
    started: datetime = trip["started_at"]
    ended: datetime | None = trip["ended_at"]
    if ended is None and trip.get("duration_min"):
        ended = started + timedelta(minutes=trip["duration_min"])
    if ended is not None:
        return ended, now - ended > REFRESH_MIN
    if now - started < OPEN_TRIP_MAX:
        return now, False
    return started + timedelta(days=1), True


def _metres(a: Point | tuple[float, float], b: Point | tuple[float, float]) -> float:
    """Distance in metres between two points ((t,) lat, lon)."""
    lat1, lon1 = a[-2], a[-1]
    lat2, lon2 = b[-2], b[-1]
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371000.0 * math.asin(min(1.0, math.sqrt(h)))


def _clean_track(rows: Any) -> list[Point]:
    """FLEETA track rows as time-ordered points, leaving out impossible jumps."""
    if not isinstance(rows, list):
        return []
    raw: list[Point] = []
    for row in rows[:TRACK_POINTS * 2]:
        if not isinstance(row, dict):
            continue
        at = validate.timestamp(row.get("at") or row.get("time") or row.get("timestamp"))
        position = validate.coordinates(
            row.get("latitude", row.get("lat")),
            row.get("longitude", row.get("lng", row.get("lon"))),
        )
        if at is not None and position is not None:
            raw.append((at.timestamp(), position[0], position[1]))
    raw.sort(key=lambda p: p[0])
    clean: list[Point] = []
    for point in raw:
        if clean:
            last = clean[-1]
            seconds = point[0] - last[0]
            metres = _metres(last, point)
            if seconds <= 0 and metres < 1:
                continue
            if seconds > 0 and metres / seconds * 3.6 > MAX_PLAUSIBLE_KMH:
                continue
        clean.append(point)
    return clean


def _cache_put(cache: OrderedDict, key: Any, value: Any, size: int) -> None:
    cache[key] = value
    cache.move_to_end(key)
    while len(cache) > size:
        cache.popitem(last=False)


class FleetaRoute:
    """Builds the car's route for a time window, for the card's map."""

    def __init__(self, hass: HomeAssistant, coordinator: FleetaCoordinator) -> None:
        self.hass = hass
        self.coordinator = coordinator
        self._tracks: OrderedDict[str, _Track] = OrderedDict()
        self._trips: OrderedDict[tuple[str, str], _Trips] = OrderedDict()
        self._roads: OrderedDict[tuple[float, ...], tuple[list[tuple[float, float]] | None, float]] = OrderedDict()
        self._failed: OrderedDict[Any, datetime] = OrderedDict()
        self._lock = asyncio.Lock()
        self._gate = _road_gate(hass)
        self._user_agent: str | None = None
        self._queue: OrderedDict[tuple[float, ...], tuple[Point, Point]] = OrderedDict()
        self._worker: asyncio.Task | None = None

    # ----- how far back -----
    @property
    def gps_days(self) -> int | None:
        """Days of GPS history FLEETA keeps on this plan, or None if the plan is not known."""
        tier = self.coordinator.data.usage.tier if self.coordinator.data else None
        return PLAN_GPS_DAYS.get(tier) if tier else None

    @property
    def history_days(self) -> int:
        """Days of history Home Assistant keeps."""
        try:
            from homeassistant.helpers.recorder import get_instance  # noqa: PLC0415

            days = int(get_instance(self.hass).keep_days)
        except Exception:  # noqa: BLE001 - recorder not loaded or not ready
            return DEFAULT_HISTORY_DAYS if "recorder" in self.hass.config.components else 0
        return max(0, min(days, 3650))

    @property
    def days(self) -> int:
        """How many days back the card may ask for."""
        return max(self.gps_days or 0, self.history_days, 1)

    def _allowance_ok(self) -> bool:
        usage = self.coordinator.data.usage
        used = usage.used_estimate
        return not (usage.limit and used is not None and used >= usage.limit * ALLOWANCE_GUARD)

    def _count_call(self) -> None:
        """Add a call made here to the count the polling is paced by."""
        usage = self.coordinator.data.usage
        if usage.fetched is not None:
            usage.calls_since_fetch += 1

    def _held(self, key: Any) -> bool:
        """True while FLEETA is not asked again after a failed call."""
        now = dt_util.utcnow()
        return any(until > now for until in (self._failed.get("all"), self._failed.get(key)) if until is not None)

    def _hold(self, key: Any, err: FleetaError) -> None:
        refused = isinstance(err, (FleetaAuthError, FleetaForbiddenError)) or (
            isinstance(err, FleetaRateLimitError) and err.monthly_limit
        )
        if refused:
            _cache_put(self._failed, "all", dt_util.utcnow() + REFUSED_RETRY, FAIL_CACHE)
        else:
            _cache_put(self._failed, key, dt_util.utcnow() + FAIL_RETRY, FAIL_CACHE)

    # ----- the route -----
    async def async_route(self, entity_id: str, psn: str, start: datetime, end: datetime) -> dict[str, Any]:
        """The route between start and end (UTC), as segments of [ms, lat, lon] points."""
        fleeta: list[list[Point]] = []
        partial_data = False
        async with self._lock:
            fleeta, partial_data = await self._fleeta_tracks(psn, start, end)
        recorded = await self._recorded(entity_id, start, end)
        points = self._merge(fleeta, recorded, start, end)
        recorded_set = set(recorded)
        segments, pending = self._segments(points, recorded_set)
        sources = []
        if any(fleeta):
            sources.append("fleeta")
        if any(p in recorded_set for p in points):
            sources.append("home_assistant")
        return {
            "segments": segments,
            "days": self.days,
            "gps_days": self.gps_days,
            "history_days": self.history_days,
            "guess_roads": bool(self.coordinator.guess_roads),
            "partial": partial_data,
            # Gaps still being guessed in the background: ask again shortly for the roads.
            "pending": pending,
            "sources": sources,
        }

    async def _fleeta_tracks(self, psn: str, start: datetime, end: datetime) -> tuple[list[list[Point]], bool]:
        """FLEETA's track of every trip that overlaps the window."""
        now = dt_util.utcnow()
        gps_days = self.gps_days
        # Nothing on this plan, or older than the plan keeps: Home Assistant's history only.
        if gps_days == 0 or (gps_days is not None and end < now - timedelta(days=gps_days)):
            return [], False
        vehicle = self.coordinator.data.vehicles.get(psn)
        position_time = vehicle.position_time if vehicle else None
        try:
            trips = await self._trips_for(psn, end, position_time)
        except FleetaError as err:
            LOGGER.debug("FLEETA route: trips not available: %s", err)
            return [], True
        tracks: list[list[Point]] = []
        failed = False
        for trip in trips:
            trip_end, finished = _trip_end(trip, now)
            if trip_end < start or trip["started_at"] > end:
                continue
            try:
                points = await self._track_for(trip, position_time, finished)
            except FleetaError as err:
                LOGGER.debug("FLEETA route: track not available: %s", err)
                failed = True
                continue
            if points:
                tracks.append(points)
        return tracks, failed

    async def _trips_for(self, psn: str, end: datetime, position_time: datetime | None) -> list[dict[str, Any]]:
        """Trips that started on the day of `end` or the day before (kept per day)."""
        now = dt_util.utcnow()
        day = dt_util.start_of_local_day(dt_util.as_local(end))
        key = (psn, day.date().isoformat())
        day_end = day + timedelta(days=1)
        cached = self._trips.get(key)
        if cached is not None:
            if day_end <= cached.fetched and now - cached.fetched < PAST_TTL:
                return cached.trips
            if day_end > cached.fetched and (
                now - cached.fetched < REFRESH_MIN
                or position_time is None
                or (cached.position_time is not None and position_time <= cached.position_time)
            ):
                return cached.trips
        if not self._allowance_ok() or self._held(key):
            return cached.trips if cached else []
        query_from = dt_util.as_utc(day) - timedelta(hours=30)
        query_to = min(dt_util.as_utc(day_end), now)
        self._count_call()
        try:
            rows = await self.coordinator.api.get_trips_between(
                psn,
                query_from.strftime("%Y-%m-%dT%H:%M:%SZ"),
                query_to.strftime("%Y-%m-%dT%H:%M:%SZ"),
                limit=100,
            )
        except FleetaError as err:
            self._hold(key, err)
            raise
        trips = [trip for trip in map(validate.trip, rows) if trip]
        LOGGER.debug("FLEETA route: %s trip(s) for %s", len(trips), key[1])
        _cache_put(self._trips, key, _Trips(trips, now, position_time), TRIPS_CACHE)
        return trips

    async def _track_for(self, trip: dict[str, Any], position_time: datetime | None, finished: bool) -> list[Point]:
        """One trip's track, read once when finished, again only after the car moved if not."""
        now = dt_util.utcnow()
        trip_id = trip["trip_id"]
        cached = self._tracks.get(trip_id)
        if cached is not None:
            self._tracks.move_to_end(trip_id)
            if (
                cached.finished
                or now - cached.fetched < REFRESH_MIN
                or position_time is None
                or (cached.position_time is not None and position_time <= cached.position_time)
            ):
                return cached.points
        if not self._allowance_ok() or self._held(trip_id):
            return cached.points if cached else []
        self._count_call()
        try:
            rows = await self.coordinator.api.get_trip_track(trip_id, TRACK_POINTS)
        except FleetaError as err:
            self._hold(trip_id, err)
            raise
        points = _clean_track(rows)
        _cache_put(self._tracks, trip_id, _Track(points, now, position_time, finished), TRACK_CACHE)
        return points

    async def _recorded(self, entity_id: str, start: datetime, end: datetime) -> list[Point]:
        """Positions Home Assistant recorded for the car's tracker."""
        if "recorder" not in self.hass.config.components:
            return []
        from homeassistant.components.recorder import history  # noqa: PLC0415
        from homeassistant.helpers.recorder import get_instance  # noqa: PLC0415

        try:
            states = await get_instance(self.hass).async_add_executor_job(
                partial(
                    history.get_significant_states,
                    self.hass,
                    start,
                    end,
                    [entity_id],
                    significant_changes_only=False,
                )
            )
        except Exception as err:  # noqa: BLE001 - history is an extra; never fail the route
            LOGGER.debug("FLEETA route: recorded positions not available: %s", type(err).__name__)
            return []
        points: list[Point] = []
        for state in states.get(entity_id, []):
            if not isinstance(state, State):
                continue
            position = validate.coordinates(state.attributes.get("latitude"), state.attributes.get("longitude"))
            if position is None:
                continue
            # The time of the GPS fix, not when Home Assistant asked FLEETA for it.
            fix = validate.timestamp(state.attributes.get("last_gps_fix"))
            at = max(fix if fix is not None and fix <= state.last_updated else state.last_updated, start)
            points.append((at.timestamp(), position[0], position[1]))
        return points

    @staticmethod
    def _merge(fleeta: list[list[Point]], recorded: list[Point], start: datetime, end: datetime) -> list[Point]:
        """FLEETA's tracks, with recorded positions only where FLEETA has none."""
        lo, hi = start.timestamp(), end.timestamp()
        covered = [(track[0][0] - 120, track[-1][0] + 120) for track in fleeta if track]
        points = [p for track in fleeta for p in track if lo <= p[0] <= hi]
        points.extend(p for p in recorded if lo <= p[0] <= hi and not any(a <= p[0] <= b for a, b in covered))
        points.sort(key=lambda p: p[0])
        merged: list[Point] = []
        for point in points:
            if merged and point[0] - merged[-1][0] < 1 and _metres(point, merged[-1]) < 30:
                continue
            merged.append(point)
        return merged

    def _segments(
        self, points: list[Point], recorded: set[Point] | frozenset[Point] = frozenset()
    ) -> tuple[list[dict[str, Any]], int]:
        """Split the points into real track and guessed gaps; also the number of gaps still being guessed.

        Between positions Home Assistant saved (minutes apart) the way is not
        known, so those are gaps too unless the car barely moved.
        """
        segments: list[dict[str, Any]] = []
        if not points:
            return segments, 0
        guess = bool(self.coordinator.guess_roads)
        paused = self._gate.paused
        missing: list[tuple[Point, Point]] = []
        current: list[Point] = [points[0]]
        for prev, point in zip(points, points[1:], strict=False):
            metres = _metres(prev, point)
            seconds = point[0] - prev[0]
            rough = prev in recorded or point in recorded
            if metres > JUMP_METRES or (metres > GAP_METRES and seconds > GAP_SECONDS) or (rough and metres > RECORDED_GAP_METRES):
                if len(current) > 1:
                    segments.append(_segment("track", current))
                road: list[tuple[float, float]] | None = None
                if guess and metres <= MAX_GUESS_KM * 1000:
                    road, known = self._road_known(prev, point)
                    if not known and not paused:
                        missing.append((prev, point))
                segments.append(_segment("road" if road else "line", _timed(prev, point, road)))
                current = [point]
            else:
                current.append(point)
        if len(current) > 1 or not segments:
            segments.append(_segment("track", current))
        if missing:
            self._queue_roads(missing)
        return segments, len(missing)

    # ----- road guessing -----
    @staticmethod
    def _road_key(a: Point, b: Point) -> tuple[float, ...]:
        return (round(a[1], 5), round(a[2], 5), round(b[1], 5), round(b[2], 5))

    def _road_known(self, a: Point, b: Point) -> tuple[list[tuple[float, float]] | None, bool]:
        """A gap's road if already worked out, and whether it has been (a failure is retried after an hour)."""
        cached = self._roads.get(self._road_key(a, b))
        if cached is None:
            return None, False
        value, stored = cached
        if value is None and time.monotonic() - stored >= ROAD_FAIL_TTL:
            return None, False
        self._roads.move_to_end(self._road_key(a, b))
        return value, True

    def _queue_roads(self, pairs: list[tuple[Point, Point]]) -> None:
        """Guess these gaps in the background, one request a second."""
        for a, b in pairs:
            if len(self._queue) >= MAX_QUEUE:
                break
            self._queue[self._road_key(a, b)] = (a, b)
        if self._queue and (self._worker is None or self._worker.done()):
            # Tied to the config entry, so it is cancelled when the integration is unloaded.
            self._worker = self.coordinator.config_entry.async_create_background_task(
                self.hass, self._road_worker(), f"{DOMAIN} road guessing"
            )

    def stop_guessing(self) -> None:
        """Forget the gaps waiting to be guessed (road guessing was switched off)."""
        self._queue.clear()

    async def _road_worker(self) -> None:
        while self._queue:
            if not self.coordinator.guess_roads or self._gate.paused:
                self._queue.clear()
                return
            _key, (a, b) = self._queue.popitem(last=False)
            try:
                await self._road(a, b)
            except Exception as err:  # noqa: BLE001 - a guess is an extra; carry on with the rest
                LOGGER.debug("Road guess failed: %s", type(err).__name__)

    async def _road(self, a: Point, b: Point) -> list[tuple[float, float]] | None:
        """The most likely road route from a to b, from the OpenStreetMap routing service."""
        key = self._road_key(a, b)
        value, known = self._road_known(a, b)
        if known:
            return value
        gate = self._gate
        async with gate.lock:
            if not self.coordinator.guess_roads or gate.paused:
                return None
            wait = ROAD_MIN_GAP - (time.monotonic() - gate.last)
            if wait > 0:
                await asyncio.sleep(wait)
                if not self.coordinator.guess_roads:
                    return None
            gate.last = time.monotonic()
            value = await self._fetch_road(a, b)
        _cache_put(self._roads, key, (value, time.monotonic()), ROAD_CACHE)
        return value

    async def _fetch_road(self, a: Point, b: Point) -> list[tuple[float, float]] | None:
        if self._user_agent is None:
            try:
                version = (await async_get_integration(self.hass, DOMAIN)).version
            except Exception:  # noqa: BLE001
                version = "unknown"
            self._user_agent = f"ha-fleeta/{version} (+https://github.com/0xwilko/ha-fleeta)"
        url = f"{ROUTING_URL}{a[2]:.6f},{a[1]:.6f};{b[2]:.6f},{b[1]:.6f}"
        try:
            async with async_get_clientsession(self.hass).get(
                url,
                params={"overview": "full", "geometries": "geojson", "alternatives": "false", "steps": "false"},
                headers={"User-Agent": self._user_agent, "Accept": "application/json"},
                timeout=aiohttp.ClientTimeout(total=ROAD_TIMEOUT),
                allow_redirects=False,
            ) as resp:
                if resp.status in (429, 503):
                    # Asked to slow down: leave the service alone for a while.
                    self._road_failed(_retry_after(resp.headers.get("Retry-After")))
                    LOGGER.debug("Road guessing paused: HTTP %s", resp.status)
                    return None
                if resp.status != 200 or resp.url.host != ROUTING_HOST:
                    LOGGER.debug("Road guess refused: HTTP %s", resp.status)
                    self._road_failed()
                    return None
                raw = await _read_limited(resp, ROAD_MAX_BYTES)
        except (TimeoutError, asyncio.TimeoutError, aiohttp.ClientError) as err:
            LOGGER.debug("Road guess not available: %s", type(err).__name__)
            self._road_failed()
            return None
        self._gate.fails = 0
        return _road_points(raw, a, b)

    def _road_failed(self, pause: float | None = None) -> None:
        """Count a failed guess; after a refusal or a few failures in a row, pause guessing."""
        gate = self._gate
        gate.fails += 1
        if pause is not None or gate.fails >= ROAD_FAILS_IN_ROW:
            gate.pause(pause or ROAD_PAUSE)
            self._queue.clear()


def _retry_after(value: str | None) -> float:
    """Seconds from a Retry-After header (a number of seconds), or the standard pause."""
    try:
        return float(value) if value is not None else ROAD_PAUSE
    except ValueError:
        return ROAD_PAUSE


def _road_points(raw: bytes | None, a: Point, b: Point) -> list[tuple[float, float]] | None:
    """The route's points from the routing service's answer, checked, or None."""
    if not raw:
        return None
    try:
        body = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(body, dict) or body.get("code") != "Ok":
        return None
    routes = body.get("routes")
    if not isinstance(routes, list) or not routes or not isinstance(routes[0], dict):
        return None
    geometry = routes[0].get("geometry")
    coords = geometry.get("coordinates") if isinstance(geometry, dict) else None
    if not isinstance(coords, list) or len(coords) < 2:
        return None
    if len(coords) > ROAD_MAX_COORDS:
        return None
    road: list[tuple[float, float]] = []
    length = 0.0
    for index, pair in enumerate(coords):
        if not isinstance(pair, list) or len(pair) < 2:
            return None
        position = validate.coordinates(pair[1], pair[0])
        if position is None:
            return None
        if road:
            step = _metres(road[-1], position)
            # Points closer together than a few metres add nothing to the line; the last is always kept.
            if step < ROAD_MIN_STEP and index < len(coords) - 1:
                continue
            length += step
        road.append(position)
    # A route far longer than the gap is not a believable guess.
    if length > _metres(a, b) * 4 + 10000:
        return None
    if len(road) > ROAD_MAX_POINTS:
        last = len(road) - 1
        road = [road[round(i * last / (ROAD_MAX_POINTS - 1))] for i in range(ROAD_MAX_POINTS)]
    return road


def _timed(a: Point, b: Point, road: list[tuple[float, float]] | None) -> list[Point]:
    """Points from a to b, along the road if there is one, with times shared out by distance."""
    middle = [p for p in (road or []) if _metres(p, a) > 5 and _metres(p, b) > 5]
    path: list[tuple[float, float]] = [(a[1], a[2]), *middle, (b[1], b[2])]
    steps = [0.0]
    for p, q in zip(path, path[1:], strict=False):
        steps.append(steps[-1] + _metres(p, q))
    total = steps[-1] or 1.0
    span = b[0] - a[0]
    return [(a[0] + span * d / total, lat, lon) for d, (lat, lon) in zip(steps, path, strict=False)]


def _segment(kind: str, points: list[Point]) -> dict[str, Any]:
    return {
        "kind": kind,
        "points": [[round(t * 1000), round(lat, 6), round(lon, 6)] for t, lat, lon in points],
    }


# ----- websocket command for the card -----
@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/route",
        vol.Required("entity_id"): cv.entity_id,
        vol.Required("start_time"): str,
        vol.Required("end_time"): str,
    }
)
@websocket_api.async_response
async def _ws_route(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Send the card the car's route for a time window."""
    entity_id: str = msg["entity_id"]
    if not connection.user.permissions.check_entity(entity_id, POLICY_READ):
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Not allowed")
        return
    entry = er.async_get(hass).async_get(entity_id)
    unique_id = entry.unique_id if entry else ""
    if entry is None or entry.platform != DOMAIN or entry.domain != "device_tracker" or not unique_id.endswith("_tracker"):
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "Not a FLEETA car")
        return
    config_entry = hass.config_entries.async_get_entry(entry.config_entry_id) if entry.config_entry_id else None
    coordinator = getattr(config_entry, "runtime_data", None) if config_entry else None
    route: FleetaRoute | None = getattr(coordinator, "route", None)
    if route is None or coordinator.data is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "FLEETA is not loaded")
        return
    now = dt_util.utcnow()
    try:
        start = dt_util.parse_datetime(msg["start_time"])
        end = dt_util.parse_datetime(msg["end_time"])
        if start is None or end is None or start.tzinfo is None or end.tzinfo is None:
            raise ValueError
        start, end = dt_util.as_utc(start), min(dt_util.as_utc(end), now)
    except (ValueError, OverflowError):
        connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, "Times must be ISO 8601 with a time zone")
        return
    if end <= start or end - start > MAX_SPAN:
        connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, "The window must be under a day long")
        return
    if start < now - timedelta(days=route.days + 1):
        connection.send_result(
            msg["id"],
            {"segments": [], "days": route.days, "gps_days": route.gps_days, "history_days": route.history_days,
             "guess_roads": bool(coordinator.guess_roads), "partial": False, "sources": [], "pending": 0},
        )
        return
    psn = unique_id[: -len("_tracker")]
    try:
        result = await route.async_route(entity_id, psn, start, end)
    except Exception:  # noqa: BLE001 - the map is an extra; report, never crash
        LOGGER.exception("FLEETA route could not be built")
        connection.send_error(msg["id"], websocket_api.ERR_UNKNOWN_ERROR, "The route could not be built")
        return
    connection.send_result(msg["id"], result)


def async_register_route_api(hass: HomeAssistant) -> None:
    """Register the card's route command once."""
    key = f"{DOMAIN}_route_api"
    if hass.data.get(key):
        return
    hass.data[key] = True
    websocket_api.async_register_command(hass, _ws_route)
