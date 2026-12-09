"""Tests for the card's route: FLEETA tracks, gaps, road guessing and its switch."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from typing import Any
from unittest.mock import patch

from freezegun.api import FrozenDateTimeFactory
import pytest

from homeassistant.core import HomeAssistant, State

from pytest_homeassistant_custom_component.common import MockConfigEntry, mock_restore_cache
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.fleeta import route as route_mod
from custom_components.fleeta.const import API_BASE_URL, ROUTING_URL

from .conftest import PSN, mock_api

TRACKER = "device_tracker.bmw_x5_50e"
SWITCH = "switch.fleeta_guess_roads_when_offline"
TRACK_PATH = "/v1/trips/trip_0002/track"
TRIPS_PATH = f"/v1/devices/{PSN}/trips"
START = datetime(2026, 11, 21, 13, 50, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def _day_after_the_trips(freezer: FrozenDateTimeFactory) -> None:
    """The day after the test trips, so they stay inside the plan's GPS history whenever the tests run."""
    freezer.move_to("2026-11-22T12:00:00Z")


def _track(gap_at: int | None = 60) -> dict[str, Any]:
    """A track every 20 s heading east, with a 4-minute, 2 km hole after point `gap_at`."""
    points = []
    t = START
    lon = -0.02
    for i in range(110):
        points.append({"at": t.isoformat().replace("+00:00", "Z"), "latitude": 52.95, "longitude": round(lon, 6), "speedKmh": 50, "heading": 90})
        if gap_at is not None and i == gap_at:
            t += timedelta(minutes=4)
            lon += 0.03  # about 2 km
        else:
            t += timedelta(seconds=20)
            lon += 0.004  # about 270 m
    return {"data": {"tripId": "trip_0002", "psn": PSN, "totalPoints": len(points), "points": points}}


def _calls(aioclient_mock: AiohttpClientMocker, path: str) -> list:
    return [c for c in aioclient_mock.mock_calls if c[1].path == path and c[1].host == "openapi.fleeta.io"]


async def _ask(ws, start: datetime, end: datetime, entity_id: str = TRACKER) -> dict[str, Any]:
    await ws.send_json_auto_id({"type": "fleeta/route", "entity_id": entity_id, "start_time": start.isoformat(), "end_time": end.isoformat()})
    return await ws.receive_json()


async def test_route_from_fleeta_track(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """The route is FLEETA's track; a hole is a straight guessed line while road guessing is off."""
    aioclient_mock.get(f"{API_BASE_URL}{TRACK_PATH}", json=_track())
    coordinator = setup_integration.runtime_data
    used_before = coordinator.data.usage.calls_since_fetch
    ws = await hass_ws_client(hass)
    msg = await _ask(ws, START - timedelta(hours=1), START + timedelta(hours=2))
    assert msg["success"], msg
    result = msg["result"]
    kinds = [s["kind"] for s in result["segments"]]
    assert kinds == ["track", "line", "track"]
    assert result["guess_roads"] is False
    assert result["days"] >= 90 and result["gps_days"] == 90
    assert result["sources"] == ["fleeta"]
    assert result["pending"] == 0
    first, gap, last = result["segments"]
    assert len(first["points"]) == 61 and len(last["points"]) == 49
    # The guessed line joins the two ends of the hole exactly.
    assert gap["points"][0] == first["points"][-1] and gap["points"][-1] == last["points"][0]
    # The FLEETA calls (trip list and track) count towards the allowance pacing.
    assert len(_calls(aioclient_mock, TRACK_PATH)) == 1
    assert coordinator.data.usage.calls_since_fetch - used_before == 2
    trips_call = [c for c in _calls(aioclient_mock, TRIPS_PATH) if "from" in c[1].query][-1]
    assert trips_call[1].query["to"].endswith("Z") and trips_call[1].query["limit"] == "100"

    # Asking again straight away uses what was read: no more FLEETA calls.
    msg = await _ask(ws, START, START + timedelta(hours=1))
    assert msg["success"]
    assert len(_calls(aioclient_mock, TRACK_PATH)) == 1


async def test_guessed_road_when_switched_on(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """With the switch on, a hole follows the road from the routing service."""
    aioclient_mock.get(f"{API_BASE_URL}{TRACK_PATH}", json=_track())
    await hass.services.async_call("switch", "turn_on", {"entity_id": SWITCH}, blocking=True)
    assert hass.states.get(SWITCH).state == "on"
    assert setup_integration.runtime_data.guess_roads is True
    # The service's road starts and ends on the gap's two ends (snapped), with a bend between.
    road = [(52.95, 0.22), (52.9501, 0.2201), (52.96, 0.23), (52.9501, 0.2499), (52.95, 0.25)]
    with patch.object(route_mod.FleetaRoute, "_fetch_road", return_value=road) as fetch:
        ws = await hass_ws_client(hass)
        # Straight away: a straight line, with the road being worked out in the background.
        msg = await _ask(ws, START, START + timedelta(hours=1))
        assert msg["success"], msg
        assert [s["kind"] for s in msg["result"]["segments"]] == ["track", "line", "track"]
        assert msg["result"]["pending"] == 1
        await hass.async_block_till_done(wait_background_tasks=True)
        # Asked again: the road.
        msg = await _ask(ws, START, START + timedelta(hours=1))
    assert msg["success"], msg
    assert msg["result"]["pending"] == 0
    assert [s["kind"] for s in msg["result"]["segments"]] == ["track", "road", "track"]
    gap = msg["result"]["segments"][1]["points"]
    assert [p[1:] for p in gap[1:-1]] == [[52.9501, 0.2201], [52.96, 0.23], [52.9501, 0.2499]]
    # Times run evenly along the road from one end of the hole to the other.
    assert gap[0][0] < gap[1][0] < gap[2][0] < gap[3][0] < gap[4][0]
    assert fetch.call_count == 1
    assert msg["result"]["guess_roads"] is True

    await hass.services.async_call("switch", "turn_off", {"entity_id": SWITCH}, blocking=True)
    assert setup_integration.runtime_data.guess_roads is False


async def test_road_service_request(hass: HomeAssistant, setup_integration: MockConfigEntry, aioclient_mock: AiohttpClientMocker) -> None:
    """The routing service is asked with a real user agent and only the two ends of the gap."""
    route = setup_integration.runtime_data.route
    a = (START.timestamp(), 52.95, -0.02)
    b = (START.timestamp() + 240, 52.95, 0.01)
    url = f"{ROUTING_URL}{a[2]:.6f},{a[1]:.6f};{b[2]:.6f},{b[1]:.6f}"
    answer = {"code": "Ok", "routes": [{"geometry": {"type": "LineString", "coordinates": [[-0.02, 52.95], [-0.005, 52.951], [0.01, 52.95]]}}]}
    aioclient_mock.get(url, json=answer)
    # Nothing is sent while road guessing is off.
    assert await route._road(a, b) is None
    assert not [c for c in aioclient_mock.mock_calls if c[1].host == "routing.openstreetmap.de"]
    setup_integration.runtime_data.guess_roads = True
    road = await route._road(a, b)
    assert road == [(52.95, -0.02), (52.951, -0.005), (52.95, 0.01)]
    call = [c for c in aioclient_mock.mock_calls if c[1].host == "routing.openstreetmap.de"][0]
    assert call[1].query["overview"] == "full"
    assert call[3]["User-Agent"].startswith("ha-fleeta/")
    assert "Authorization" not in call[3]
    # Asked once; the answer is kept.
    assert await route._road(a, b) == road
    assert len([c for c in aioclient_mock.mock_calls if c[1].host == "routing.openstreetmap.de"]) == 1


def test_road_answer_checks() -> None:
    """Only a sensible route from the service is used."""
    a = (0.0, 52.95, -0.02)
    b = (240.0, 52.95, 0.01)
    good = {"code": "Ok", "routes": [{"geometry": {"coordinates": [[-0.02, 52.95], [0.01, 52.95]]}}]}
    assert route_mod._road_points(json.dumps(good).encode(), a, b) == [(52.95, -0.02), (52.95, 0.01)]
    assert route_mod._road_points(b"not json", a, b) is None
    assert route_mod._road_points(json.dumps({"code": "NoRoute"}).encode(), a, b) is None
    bad_coord = {"code": "Ok", "routes": [{"geometry": {"coordinates": [[-0.02, 95.0], [0.01, 52.95]]}}]}
    assert route_mod._road_points(json.dumps(bad_coord).encode(), a, b) is None
    # A route that wanders far further than the gap is not believable.
    detour = {"code": "Ok", "routes": [{"geometry": {"coordinates": [[-0.02, 52.95], [1.5, 53.5], [0.01, 52.95]]}}]}
    assert route_mod._road_points(json.dumps(detour).encode(), a, b) is None


def test_track_cleaning() -> None:
    """Track points are put in time order and impossible jumps are left out."""
    rows = [
        {"at": "2026-11-21T13:50:20Z", "latitude": 52.95, "longitude": -0.016},
        {"at": "2026-11-21T13:50:00Z", "latitude": 52.95, "longitude": -0.02},
        {"at": "2026-11-21T13:50:40Z", "latitude": 55.0, "longitude": 3.0},  # glitch
        {"at": "2026-11-21T13:51:00Z", "latitude": 52.95, "longitude": -0.012},
        {"at": None, "latitude": 52.95, "longitude": -0.01},
        "junk",
    ]
    points = route_mod._clean_track(rows)
    assert [p[2] for p in points] == [-0.02, -0.016, -0.012]


async def test_no_calls_when_allowance_nearly_used(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """Near the end of the monthly allowance the route asks FLEETA nothing."""
    aioclient_mock.get(f"{API_BASE_URL}{TRACK_PATH}", json=_track())
    usage = setup_integration.runtime_data.data.usage
    usage.used = usage.limit
    before = len(aioclient_mock.mock_calls)
    ws = await hass_ws_client(hass)
    msg = await _ask(ws, START, START + timedelta(hours=1))
    assert msg["success"]
    assert msg["result"]["segments"] == []
    assert len(aioclient_mock.mock_calls) == before


async def test_route_refuses_bad_requests(
    hass: HomeAssistant, setup_integration: MockConfigEntry, hass_ws_client: WebSocketGenerator
) -> None:
    """Only FLEETA cars, sensible windows and times with a zone are accepted."""
    ws = await hass_ws_client(hass)
    msg = await _ask(ws, START, START + timedelta(hours=1), entity_id="device_tracker.someone_else")
    assert not msg["success"] and msg["error"]["code"] == "not_found"
    msg = await _ask(ws, START - timedelta(hours=20), START + timedelta(hours=10))
    assert not msg["success"] and msg["error"]["code"] == "invalid_format"
    await ws.send_json_auto_id({"type": "fleeta/route", "entity_id": TRACKER, "start_time": "2026-11-21T13:00:00", "end_time": "2026-11-21T14:00:00"})
    msg = await ws.receive_json()
    assert not msg["success"] and msg["error"]["code"] == "invalid_format"
    for bad in ("2026-13-45T00:00:00Z", "0001-01-01T00:00:00+14:00", "yesterday"):
        await ws.send_json_auto_id({"type": "fleeta/route", "entity_id": TRACKER, "start_time": bad, "end_time": "2026-11-21T14:00:00Z"})
        msg = await ws.receive_json()
        assert not msg["success"] and msg["error"]["code"] == "invalid_format", bad
    # Older than the plan keeps: an empty route, with how far back it can go.
    old = datetime.now(timezone.utc) - timedelta(days=400)
    msg = await _ask(ws, old, old + timedelta(hours=2))
    assert msg["success"] and msg["result"]["segments"] == [] and msg["result"]["days"] >= 90


async def test_switch_remembered(
    hass: HomeAssistant, aioclient_mock: AiohttpClientMocker, config_entry: MockConfigEntry
) -> None:
    """Road guessing stays on across a restart."""
    mock_restore_cache(hass, [State(SWITCH, "on")])
    mock_api(aioclient_mock)
    config_entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(config_entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(SWITCH).state == "on"
    assert config_entry.runtime_data.guess_roads is True


def _gaps(count: int) -> list[tuple[tuple[float, float, float], tuple[float, float, float]]]:
    t = START.timestamp()
    return [((t + i * 600, 52.95, -0.02 + i * 0.05), (t + i * 600 + 240, 52.95, 0.01 + i * 0.05)) for i in range(count)]


async def test_switching_off_stops_road_guessing(hass: HomeAssistant, setup_integration: MockConfigEntry) -> None:
    """Gaps already waiting are not sent once road guessing is switched off."""
    route = setup_integration.runtime_data.route
    await hass.services.async_call("switch", "turn_on", {"entity_id": SWITCH}, blocking=True)
    # The switch forgets the gaps waiting.
    for a, b in _gaps(3):
        route._queue[route._road_key(a, b)] = (a, b)
    await hass.services.async_call("switch", "turn_off", {"entity_id": SWITCH}, blocking=True)
    assert not route._queue

    # Switched off while the guessing is under way: the rest is never sent.
    await hass.services.async_call("switch", "turn_on", {"entity_id": SWITCH}, blocking=True)

    async def first_then_off(*_args: Any) -> None:
        setup_integration.runtime_data.guess_roads = False

    with (
        patch.object(route_mod, "ROAD_MIN_GAP", 0),
        patch.object(route_mod.FleetaRoute, "_fetch_road", side_effect=first_then_off) as fetch,
    ):
        route._queue_roads(_gaps(5))
        await hass.async_block_till_done(wait_background_tasks=True)
    assert fetch.call_count == 1
    assert not route._queue


async def test_unload_stops_road_guessing(hass: HomeAssistant, setup_integration: MockConfigEntry) -> None:
    """Unloading the integration cancels the guessing still waiting."""
    route = setup_integration.runtime_data.route
    setup_integration.runtime_data.guess_roads = True
    with patch.object(route_mod.FleetaRoute, "_fetch_road", return_value=None) as fetch:
        route._queue_roads(_gaps(5))
        worker = route._worker
        assert await hass.config_entries.async_unload(setup_integration.entry_id)
        await hass.async_block_till_done(wait_background_tasks=True)
    assert worker is not None and worker.done()
    assert fetch.call_count <= 1


async def test_routing_service_refusal_pauses_guessing(
    hass: HomeAssistant, setup_integration: MockConfigEntry, aioclient_mock: AiohttpClientMocker
) -> None:
    """If the routing service asks us to slow down, nothing more is sent for a while."""
    route = setup_integration.runtime_data.route
    setup_integration.runtime_data.guess_roads = True
    (a, b), (c, d) = _gaps(2)
    aioclient_mock.get(f"{ROUTING_URL}{a[2]:.6f},{a[1]:.6f};{b[2]:.6f},{b[1]:.6f}", status=429, headers={"Retry-After": "1200"})
    assert await route._road(a, b) is None
    assert route._gate.paused
    assert await route._road(c, d) is None
    assert len([call for call in aioclient_mock.mock_calls if call[1].host == "routing.openstreetmap.de"]) == 1
    # While paused, gaps are drawn straight and nothing is waiting to be guessed.
    segments, pending = route._segments([a, b])
    assert [s["kind"] for s in segments] == ["line"] and pending == 0


async def test_failed_fleeta_call_not_repeated(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """A track FLEETA would not give is not asked for again on every refresh."""
    aioclient_mock.get(f"{API_BASE_URL}{TRACK_PATH}", status=500, json={"message": "oops"})
    ws = await hass_ws_client(hass)
    for _ in range(3):
        msg = await _ask(ws, START, START + timedelta(hours=1))
        assert msg["success"]
    assert len(_calls(aioclient_mock, TRACK_PATH)) == 1


async def test_used_up_allowance_stops_route_calls(
    hass: HomeAssistant,
    setup_integration: MockConfigEntry,
    aioclient_mock: AiohttpClientMocker,
    hass_ws_client: WebSocketGenerator,
) -> None:
    """When FLEETA says the monthly allowance is used up, the route stops asking it."""
    aioclient_mock.get(f"{API_BASE_URL}{TRACK_PATH}", status=429, json={"code": "monthly_limit_exceeded"})
    ws = await hass_ws_client(hass)
    msg = await _ask(ws, START, START + timedelta(hours=1))
    assert msg["success"]
    before = len(aioclient_mock.mock_calls)
    msg = await _ask(ws, START - timedelta(hours=20), START - timedelta(hours=19))
    assert msg["success"]
    assert len(aioclient_mock.mock_calls) == before


def test_trip_end() -> None:
    """A trip's end comes from its end time, else its duration; with neither, an old trip is closed."""
    now = datetime(2026, 11, 22, 12, 0, tzinfo=timezone.utc)
    by_duration = {"started_at": now - timedelta(hours=3), "ended_at": None, "duration_min": 30}
    assert route_mod._trip_end(by_duration, now) == (now - timedelta(hours=2, minutes=30), True)
    going = {"started_at": now - timedelta(minutes=20), "ended_at": None, "duration_min": None}
    assert route_mod._trip_end(going, now) == (now, False)
    stuck = {"started_at": now - timedelta(days=40), "ended_at": None, "duration_min": None}
    assert route_mod._trip_end(stuck, now)[1] is True
    just_ended = {"started_at": now - timedelta(minutes=30), "ended_at": now - timedelta(minutes=2), "duration_min": 28}
    assert route_mod._trip_end(just_ended, now) == (now - timedelta(minutes=2), False)


async def test_saved_positions_are_not_real_track(hass: HomeAssistant, setup_integration: MockConfigEntry) -> None:
    """Between positions Home Assistant saved, the way is a guess, even when they are close in time."""
    route = setup_integration.runtime_data.route
    t = START.timestamp()
    saved = [(t, 52.95, -0.02), (t + 120, 52.95, -0.015), (t + 240, 52.95, -0.0149)]
    segments, _pending = route._segments(saved, set(saved))
    assert [s["kind"] for s in segments] == ["line", "track"]


def test_long_road_thinned_not_cut() -> None:
    """A long road is thinned evenly and still ends where the gap ends."""
    a = (0.0, 52.0, -1.0)
    b = (3600.0, 52.0, 0.0)
    coords = [[-1.0 + i / 9999, 52.0] for i in range(10000)]
    raw = json.dumps({"code": "Ok", "routes": [{"geometry": {"coordinates": coords}}]}).encode()
    road = route_mod._road_points(raw, a, b)
    assert road is not None and len(road) <= route_mod.ROAD_MAX_POINTS
    assert road[0] == (52.0, -1.0) and road[-1] == (52.0, 0.0)
