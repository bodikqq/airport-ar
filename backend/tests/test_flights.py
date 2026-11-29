from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest

from app.contracts import validate_contract
from app.flights import (
    DisabledFlightProvider,
    FlightBoardData,
    FlightBoardService,
    FlightProviderError,
    FlightRecord,
    HttpFlightBoardProvider,
    get_airport_flights,
    reset_flight_service,
)


FIXED_NOW = datetime(2026, 11, 29, 8, 0, tzinfo=UTC)


def parse_flights(
    payload: Any,
    direction: str,
    flight_number: str | None,
    limit: int,
) -> list[FlightRecord]:
    if not isinstance(payload, dict):
        raise ValueError("payload must be an object")
    raw_flights = payload.get("flights")
    if not isinstance(raw_flights, list):
        raise ValueError("flights must be a list")
    records: list[FlightRecord] = []
    for raw in raw_flights:
        if not isinstance(raw, dict):
            raise ValueError("flight must be an object")
        records.append(
            FlightRecord(
                flight_number=raw.get("flight_number"),
                airline=raw.get("airline"),
                status=raw.get("status"),
                scheduled_at=_parse_timestamp(raw.get("scheduled_at")),
                estimated_at=_parse_timestamp(raw.get("estimated_at")),
                actual_at=_parse_timestamp(raw.get("actual_at")),
                gate=raw.get("gate"),
                terminal=raw.get("terminal"),
                origin=raw.get("origin"),
                destination=raw.get("destination"),
            )
        )
    return records[:limit]


def _parse_timestamp(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def http_provider(
    handler,
    *,
    client: httpx.Client | None = None,
) -> HttpFlightBoardProvider:
    active_client = client or httpx.Client(
        transport=httpx.MockTransport(handler)
    )
    return HttpFlightBoardProvider(
        provider_id="example-flights",
        provider_name="Example provider",
        provider_url="https://example.test/flights",
        free_tier_note="Test free tier.",
        request_url=lambda direction: f"https://example.test/{direction}",
        headers={"X-Test-Key": "test"},
        parse=parse_flights,
        client=active_client,
    )


def test_http_provider_success_normalizes_missing_optional_fields() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/arrivals"
        return httpx.Response(
            200,
            json={
                "flights": [
                    {
                        "flight_number": "FR1234",
                        "airline": "Ryanair",
                        "status": "scheduled",
                        "scheduled_at": "2026-11-29T09:30:00Z",
                        "origin": "Dublin",
                    }
                ]
            },
        )

    provider = http_provider(handler)
    data = provider.fetch_board("arrivals", None, 5)

    assert len(data.flights) == 1
    assert data.flights[0].gate is None
    service = FlightBoardService(provider)
    payload = service.get_board("arrivals")
    assert validate_contract("live-flight-board", payload) == []
    assert payload["status"] == "ok"
    assert payload["flights"][0]["gate"] is None
    assert payload["flights"][0]["scheduledAt"] == "2026-11-29T09:30:00Z"


def test_http_provider_empty_board_is_empty_not_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"flights": []})

    provider = http_provider(handler)
    payload = FlightBoardService(provider).get_board("departures")

    assert validate_contract("live-flight-board", payload) == []
    assert payload["status"] == "empty"
    assert payload["flights"] == []
    assert payload["stale"] is False


def test_http_provider_retries_429_once_then_succeeds() -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        if calls["count"] == 1:
            return httpx.Response(429, json={"error": "rate limited"})
        return httpx.Response(200, json={"flights": []})

    provider = http_provider(handler)
    data = provider.fetch_board("arrivals", None, 5)

    assert calls["count"] == 2
    assert data.flights == ()


def test_http_provider_timeout_retries_once_then_fails() -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        raise httpx.ReadTimeout("timed out", request=request)

    provider = http_provider(handler)
    with pytest.raises(FlightProviderError) as exc_info:
        provider.fetch_board("arrivals", None, 5)

    assert calls["count"] == 2
    assert exc_info.value.transient is True


def test_http_provider_malformed_payload_does_not_retry() -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        return httpx.Response(200, content=b"not-json")

    provider = http_provider(handler)
    with pytest.raises(FlightProviderError):
        provider.fetch_board("arrivals", None, 5)

    assert calls["count"] == 1


class FakeProvider:
    id = "fake-flights"
    name = "Fake provider"
    url = "https://example.test/flights"
    free_tier_note = "Fake free tier."
    enabled = True

    def __init__(self) -> None:
        self.calls = 0
        self.error: FlightProviderError | None = None
        self.flights: tuple[FlightRecord, ...] = (
            FlightRecord(
                flight_number="FR1234",
                airline="Ryanair",
                scheduled_at=FIXED_NOW,
            ),
        )

    def fetch_board(self, direction, flight_number, limit):
        self.calls += 1
        if self.error is not None:
            raise self.error
        return FlightBoardData(flights=self.flights, retrieved_at=FIXED_NOW)


def test_cache_hit_avoids_second_provider_call() -> None:
    provider = FakeProvider()
    service = FlightBoardService(provider, cache_ttl_seconds=90)

    first = service.get_board("arrivals")
    second = service.get_board("arrivals")

    assert provider.calls == 1
    assert first["retrievedAt"] == second["retrievedAt"]
    assert first["stale"] is False
    assert second["stale"] is False


def test_stale_snapshot_is_served_after_failure() -> None:
    provider = FakeProvider()
    now = {"value": 0.0}
    service = FlightBoardService(
        provider,
        cache_ttl_seconds=60,
        clock=lambda: now["value"],
    )

    fresh = service.get_board("arrivals")
    assert fresh["status"] == "ok"

    provider.error = FlightProviderError("provider down", transient=True)
    now["value"] = 61.0
    stale = service.get_board("arrivals")

    assert validate_contract("live-flight-board", stale) == []
    assert provider.calls == 2
    assert stale["stale"] is True
    assert stale["status"] == "ok"
    assert stale["flights"][0]["flightNumber"] == "FR1234"
    assert stale["source"]["retrievalStatus"] == "partial"


def test_disabled_provider_returns_contract_valid_unavailable_payload(
    monkeypatch,
) -> None:
    monkeypatch.delenv("AEROLENS_FLIGHTS_PROVIDER", raising=False)
    reset_flight_service()
    try:
        payload = get_airport_flights("arrivals")
    finally:
        reset_flight_service()

    assert validate_contract("live-flight-board", payload) == []
    assert payload["status"] == "unavailable"
    assert payload["flights"] == []
    assert payload["retrievedAt"] is None
    assert payload["source"]["retrievalStatus"] == "unavailable"
    assert payload["source"]["dataNature"] == "live"
    assert payload["provider"]["id"] == DisabledFlightProvider.id


def test_configured_provider_stays_disabled_and_hides_the_key(
    monkeypatch,
) -> None:
    monkeypatch.setenv("AEROLENS_FLIGHTS_PROVIDER", "aviationstack")
    monkeypatch.setenv("AEROLENS_FLIGHTS_API_KEY", "secret-test-key")
    monkeypatch.setenv("AEROLENS_FLIGHTS_BASE_URL", "https://example.test")
    reset_flight_service()
    try:
        payload = get_airport_flights("departures")
    finally:
        reset_flight_service()

    assert validate_contract("live-flight-board", payload) == []
    assert payload["status"] == "unavailable"
    assert "aviationstack" in payload["reason"]
    assert "secret-test-key" not in str(payload)
