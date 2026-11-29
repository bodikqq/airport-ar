from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
import json
import logging
import os
import threading
import time
from typing import Any, Callable, Literal, Mapping, Protocol, Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from .contracts import CHAT_RESPONSE_CONTRACT_VERSION, validate_contract


logger = logging.getLogger("aerolens.flights")

Direction = Literal["arrivals", "departures"]
BoardStatus = Literal["ok", "empty", "unavailable"]

AIRPORT_IATA = "KSC"
AIRPORT_ICAO = "LZKZ"
AIRPORT_NAME = "Košice Airport"
LOCAL_TIMEZONE = "Europe/Bratislava"
DEFAULT_CACHE_TTL_SECONDS = 90
MIN_CACHE_TTL_SECONDS = 60
MAX_CACHE_TTL_SECONDS = 120
DEFAULT_TIMEOUT_SECONDS = 8.0
MAX_FLIGHTS = 10


class FlightProviderError(Exception):
    def __init__(
        self,
        message: str,
        *,
        transient: bool = False,
        status_code: int | None = None,
    ) -> None:
        self.message = message
        self.transient = transient
        self.status_code = status_code
        super().__init__(message)


@dataclass(frozen=True)
class FlightRecord:
    flight_number: str | None = None
    airline: str | None = None
    status: str | None = None
    scheduled_at: datetime | None = None
    estimated_at: datetime | None = None
    actual_at: datetime | None = None
    gate: str | None = None
    terminal: str | None = None
    origin: str | None = None
    destination: str | None = None

    def as_payload(self) -> dict[str, str | None]:
        return {
            "flightNumber": self.flight_number,
            "airline": self.airline,
            "status": self.status,
            "scheduledAt": _utc_iso(self.scheduled_at),
            "scheduledAtLocal": _local_iso(self.scheduled_at),
            "estimatedAt": _utc_iso(self.estimated_at),
            "estimatedAtLocal": _local_iso(self.estimated_at),
            "actualAt": _utc_iso(self.actual_at),
            "actualAtLocal": _local_iso(self.actual_at),
            "gate": self.gate,
            "terminal": self.terminal,
            "origin": self.origin,
            "destination": self.destination,
        }


@dataclass(frozen=True)
class FlightBoardData:
    flights: tuple[FlightRecord, ...]
    retrieved_at: datetime


class FlightProvider(Protocol):
    id: str
    name: str
    url: str
    free_tier_note: str
    enabled: bool

    def fetch_board(
        self,
        direction: Direction,
        flight_number: str | None,
        limit: int,
    ) -> FlightBoardData:
        ...


@dataclass(frozen=True)
class DisabledFlightProvider:
    reason: str = (
        "No free KSC flight provider has been verified; live flight data is "
        "disabled."
    )
    id: str = "live-flight-disabled"
    name: str = "Live flight data"
    url: str = "https://www.airportkosice.sk/en/flights"
    free_tier_note: str = (
        "No free KSC flight provider has been verified; live flight data is "
        "disabled."
    )
    enabled: bool = False

    def fetch_board(
        self,
        direction: Direction,
        flight_number: str | None,
        limit: int,
    ) -> FlightBoardData:
        raise FlightProviderError(self.reason, transient=False)


class HttpFlightBoardProvider:
    """Provider-neutral HTTP adapter for a future verified flight source.

    The parser and request URL are injected so the transport, retries, and
    normalization stay provider-agnostic. It is not wired to a live source by
    default.
    """

    def __init__(
        self,
        *,
        provider_id: str,
        provider_name: str,
        provider_url: str,
        free_tier_note: str,
        request_url: Callable[[Direction], str],
        headers: Mapping[str, str],
        parse: Callable[
            [Any, Direction, str | None, int],
            Sequence[FlightRecord],
        ],
        client: httpx.Client | None = None,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    ) -> None:
        self.id = provider_id
        self.name = provider_name
        self.url = provider_url
        self.free_tier_note = free_tier_note
        self.enabled = True
        self._request_url = request_url
        self._headers = dict(headers)
        self._parse = parse
        self._client = client or httpx.Client(timeout=timeout_seconds)
        self._owns_client = client is None
        self._timeout_seconds = timeout_seconds

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def fetch_board(
        self,
        direction: Direction,
        flight_number: str | None,
        limit: int,
    ) -> FlightBoardData:
        url = self._request_url(direction)
        last_error: FlightProviderError | None = None
        for attempt in range(2):
            try:
                response = self._client.get(
                    url,
                    headers=self._headers,
                    timeout=self._timeout_seconds,
                )
            except httpx.TimeoutException as exc:
                last_error = FlightProviderError(
                    "The live flight provider timed out.",
                    transient=True,
                )
            except httpx.HTTPError as exc:
                last_error = FlightProviderError(
                    "The live flight provider is unreachable.",
                    transient=True,
                )
            else:
                if response.status_code == 429:
                    last_error = FlightProviderError(
                        "The live flight provider is rate limiting requests.",
                        transient=True,
                        status_code=429,
                    )
                elif response.status_code >= 500:
                    last_error = FlightProviderError(
                        "The live flight provider returned an upstream error.",
                        transient=True,
                        status_code=response.status_code,
                    )
                elif response.status_code >= 400:
                    raise FlightProviderError(
                        "The live flight provider rejected the request.",
                        transient=False,
                        status_code=response.status_code,
                    )
                else:
                    try:
                        payload = response.json()
                    except ValueError as exc:
                        raise FlightProviderError(
                            "The live flight provider returned malformed JSON.",
                            transient=False,
                        ) from exc
                    try:
                        flights = tuple(
                            self._parse(
                                payload,
                                direction,
                                flight_number,
                                limit,
                            )
                        )
                    except (KeyError, TypeError, ValueError) as exc:
                        raise FlightProviderError(
                            "The live flight provider returned a malformed "
                            "payload.",
                            transient=False,
                        ) from exc
                    return FlightBoardData(
                        flights=flights,
                        retrieved_at=datetime.now(UTC),
                    )
            if attempt == 0:
                continue
            assert last_error is not None
            raise last_error
        raise last_error or FlightProviderError(
            "The live flight provider is unavailable."
        )


@dataclass(frozen=True)
class _CachedBoard:
    data: FlightBoardData
    expires_at: float


class FlightBoardService:
    def __init__(
        self,
        provider: FlightProvider,
        *,
        cache_ttl_seconds: int = DEFAULT_CACHE_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.provider = provider
        self._cache_ttl_seconds = max(
            MIN_CACHE_TTL_SECONDS,
            min(MAX_CACHE_TTL_SECONDS, int(cache_ttl_seconds)),
        )
        self._clock = clock
        self._cache: dict[tuple[str, str], _CachedBoard] = {}
        self._lock = threading.Lock()
        self._last_successful_fetch_at: datetime | None = None

    def provider_descriptor(self) -> dict[str, Any]:
        return {
            "id": self.provider.id,
            "name": self.provider.name,
            "url": self.provider.url,
            "freeTierNote": self.provider.free_tier_note,
            "lastSuccessfulFetchAt": _utc_iso(
                self._last_successful_fetch_at
            ),
            "enabled": self.provider.enabled,
        }

    def get_board(
        self,
        direction: Direction,
        flight_number: str | None = None,
        limit: int = 5,
    ) -> dict[str, Any]:
        if direction not in ("arrivals", "departures"):
            raise ValueError("direction must be 'arrivals' or 'departures'.")
        normalized_flight_number = (
            flight_number.strip().upper()
            if isinstance(flight_number, str) and flight_number.strip()
            else None
        )
        normalized_limit = max(1, min(MAX_FLIGHTS, int(limit)))
        key = (direction, normalized_flight_number or "")
        now_monotonic = self._clock()
        with self._lock:
            cached = self._cache.get(key)
        if cached is not None and now_monotonic < cached.expires_at:
            return self._payload(
                cached.data,
                direction=direction,
                limit=normalized_limit,
                status="ok" if cached.data.flights else "empty",
                stale=False,
                reason=None,
            )

        try:
            data = self.provider.fetch_board(
                direction,
                normalized_flight_number,
                normalized_limit,
            )
        except FlightProviderError as exc:
            if cached is not None:
                return self._payload(
                    cached.data,
                    direction=direction,
                    limit=normalized_limit,
                    status="ok" if cached.data.flights else "empty",
                    stale=True,
                    reason=exc.message,
                )
            return self._unavailable_payload(direction, exc.message)
        except Exception:
            logger.exception("Unexpected live flight provider failure")
            if cached is not None:
                return self._payload(
                    cached.data,
                    direction=direction,
                    limit=normalized_limit,
                    status="ok" if cached.data.flights else "empty",
                    stale=True,
                    reason="Live flight data is temporarily unavailable.",
                )
            return self._unavailable_payload(
                direction,
                "Live flight data is temporarily unavailable.",
            )

        with self._lock:
            self._cache[key] = _CachedBoard(
                data=data,
                expires_at=now_monotonic + self._cache_ttl_seconds,
            )
            self._last_successful_fetch_at = data.retrieved_at
        return self._payload(
            data,
            direction=direction,
            limit=normalized_limit,
            status="ok" if data.flights else "empty",
            stale=False,
            reason=None,
        )

    def _payload(
        self,
        data: FlightBoardData,
        *,
        direction: Direction,
        limit: int,
        status: BoardStatus,
        stale: bool,
        reason: str | None,
    ) -> dict[str, Any]:
        retrieved_at = _utc_iso(data.retrieved_at)
        return {
            "contractVersion": CHAT_RESPONSE_CONTRACT_VERSION,
            "direction": direction,
            "airport": {
                "iata": AIRPORT_IATA,
                "icao": AIRPORT_ICAO,
                "name": AIRPORT_NAME,
            },
            "status": status,
            "stale": stale,
            "provider": self._provider_payload(),
            "retrievedAt": retrieved_at,
            "generatedAt": _utc_iso(datetime.now(UTC)),
            "timezone": LOCAL_TIMEZONE,
            "reason": reason,
            "flights": [
                flight.as_payload()
                for flight in data.flights[:limit]
            ],
            "source": {
                "id": f"flight-{self.provider.id}",
                "type": "official",
                "label": self.provider.name,
                "url": self.provider.url,
                "synthetic": False,
                "retrievedAt": retrieved_at,
                "updatedAt": None,
                "retrievalStatus": "partial" if stale else "full",
                "dataNature": "live",
                "provider": self.provider.name,
            },
        }

    def _unavailable_payload(
        self,
        direction: Direction,
        reason: str,
    ) -> dict[str, Any]:
        return {
            "contractVersion": CHAT_RESPONSE_CONTRACT_VERSION,
            "direction": direction,
            "airport": {
                "iata": AIRPORT_IATA,
                "icao": AIRPORT_ICAO,
                "name": AIRPORT_NAME,
            },
            "status": "unavailable",
            "stale": False,
            "provider": self._provider_payload(),
            "retrievedAt": None,
            "generatedAt": _utc_iso(datetime.now(UTC)),
            "timezone": LOCAL_TIMEZONE,
            "reason": reason,
            "flights": [],
            "source": {
                "id": f"flight-{self.provider.id}",
                "type": "official",
                "label": self.provider.name,
                "url": self.provider.url,
                "synthetic": False,
                "retrievedAt": None,
                "updatedAt": None,
                "checkedDate": _local_today(),
                "retrievalStatus": "unavailable",
                "dataNature": "live",
                "provider": self.provider.name,
            },
        }

    def _provider_payload(self) -> dict[str, str]:
        return {
            "id": self.provider.id,
            "name": self.provider.name,
            "url": self.provider.url,
            "freeTierNote": self.provider.free_tier_note,
        }


def _utc_iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return (
        value.astimezone(UTC)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def _local_zone() -> Any:
    try:
        return ZoneInfo(LOCAL_TIMEZONE)
    except ZoneInfoNotFoundError:
        return datetime.now(UTC).astimezone().tzinfo or UTC


def _local_iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.astimezone(_local_zone()).replace(microsecond=0).isoformat()


def _local_today() -> str:
    return datetime.now(UTC).astimezone(_local_zone()).date().isoformat()


@dataclass(frozen=True)
class FlightProviderSettings:
    provider: str
    api_key: str
    base_url: str

    @classmethod
    def from_env(cls) -> FlightProviderSettings:
        return cls(
            provider=os.getenv("AEROLENS_FLIGHTS_PROVIDER", "").strip().lower(),
            api_key=os.getenv("AEROLENS_FLIGHTS_API_KEY", "").strip(),
            base_url=os.getenv("AEROLENS_FLIGHTS_BASE_URL", "").strip(),
        )


def build_provider_from_env(
    settings: FlightProviderSettings | None = None,
) -> FlightProvider:
    active = settings or FlightProviderSettings.from_env()
    if not active.provider:
        return DisabledFlightProvider()
    return DisabledFlightProvider(
        reason=(
            f"Provider '{active.provider}' is configured, but no verified free "
            "KSC adapter is available. Live flight data remains disabled."
        )
    )


_DEFAULT_SERVICE: FlightBoardService | None = None
_DEFAULT_SERVICE_LOCK = threading.Lock()


def get_flight_service() -> FlightBoardService:
    global _DEFAULT_SERVICE
    if _DEFAULT_SERVICE is None:
        with _DEFAULT_SERVICE_LOCK:
            if _DEFAULT_SERVICE is None:
                _DEFAULT_SERVICE = FlightBoardService(
                    build_provider_from_env()
                )
    return _DEFAULT_SERVICE


def reset_flight_service() -> None:
    global _DEFAULT_SERVICE
    with _DEFAULT_SERVICE_LOCK:
        _DEFAULT_SERVICE = None


def get_airport_flights(
    direction: str,
    flight_number: str | None = None,
    limit: int = 5,
) -> dict[str, Any]:
    service = get_flight_service()
    try:
        payload = service.get_board(
            direction,  # type: ignore[arg-type]
            flight_number=flight_number,
            limit=limit,
        )
    except ValueError as exc:
        payload = service._unavailable_payload(  # noqa: SLF001
            "arrivals",
            str(exc),
        )
    issues = validate_contract("live-flight-board", payload)
    if issues:
        logger.error(
            "Live flight board failed contract validation: %s",
            json.dumps([issue.as_dict() for issue in issues], ensure_ascii=False),
        )
        payload = service._unavailable_payload(  # noqa: SLF001
            payload.get("direction", "arrivals"),
            "Live flight data failed contract validation.",
        )
    return payload
