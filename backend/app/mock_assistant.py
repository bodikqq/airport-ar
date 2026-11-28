from __future__ import annotations

import hashlib
import re
from datetime import UTC, datetime
from typing import Any

from .data import (
    DEMO_FLIGHT,
    DESTINATIONS_BY_ID,
    DEMO_MAP,
    flight_source,
    map_source,
)


def utc_now() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _normalize(value: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", value.casefold()))


def _contains_phrase(message: str, phrase: str) -> bool:
    normalized_message = f" {_normalize(message)} "
    normalized_phrase = f" {_normalize(phrase)} "
    return normalized_phrase in normalized_message


def resolve_destination(message: str) -> dict[str, Any] | None:
    candidates: list[tuple[str, dict[str, Any]]] = []
    for destination in DEMO_MAP["destinations"]:
        candidates.append((destination["name"], destination))
        candidates.extend(
            (alias, destination) for alias in destination["aliases"]
        )
    for phrase, destination in sorted(candidates, key=lambda item: len(item[0]), reverse=True):
        if _contains_phrase(message, phrase):
            return destination
    return None


def mock_chat_response(
    message: str,
    demo_flight_id: str | None = None,
) -> dict[str, Any]:
    response_id = "chat-mock-" + hashlib.sha256(
        _normalize(message).encode("utf-8")
    ).hexdigest()[:12]
    actions: list[dict[str, str]] = []
    sources = [map_source()]

    stop_phrases = (
        "stop navigation",
        "cancel navigation",
        "stop route",
        "end navigation",
    )
    if any(_contains_phrase(message, phrase) for phrase in stop_phrases):
        actions.append({"type": "STOP_NAVIGATION"})
        reply = (
            "Mock mode returned STOP_NAVIGATION for the client to validate. "
            "No route state was changed by the API."
        )
    else:
        destination = resolve_destination(message)
        seeded_flight = DEMO_FLIGHT["flight"]
        seeded_flight_id = seeded_flight["id"]
        asks_about_gate = any(
            _contains_phrase(message, phrase)
            for phrase in (
                "my gate",
                "where is my gate",
                "which gate",
                "gate status",
            )
        ) or (
            demo_flight_id is not None
            and _contains_phrase(message, "gate")
        )
        asks_about_status = any(
            _contains_phrase(message, phrase)
            for phrase in (
                "demo-100",
                "demo flight",
                "my flight",
                "flight status",
                "flight delayed",
                "flight cancelled",
                "boarding",
                "scheduled departure",
            )
        )
        flight_question = asks_about_gate or asks_about_status
        unknown_flight_context = (
            demo_flight_id is not None
            and demo_flight_id != seeded_flight_id
            and flight_question
        )

        if unknown_flight_context:
            reply = (
                f'Mock mode has no data for demoFlightId "{demo_flight_id}". '
                "Live flight lookup is not connected, so the gate or status "
                "is unknown and no navigation action was returned."
            )
        elif asks_about_status and not asks_about_gate:
            sources.append(flight_source())
            reply = (
                f'{seeded_flight_id} is a synthetic '
                f'{seeded_flight["status"].replace("_", " ")} demo flight '
                'assigned to the Gate A1 destination. Live flight '
                "data is not connected in mock mode."
            )
        elif destination is not None or asks_about_gate:
            destination = destination or DESTINATIONS_BY_ID.get(
                seeded_flight["gateDestinationId"]
            )
            if destination is None:
                reply = (
                    "Mock mode could not resolve the seeded demo gate. "
                    "No navigation action was returned."
                )
            else:
                actions.append(
                    {
                        "type": "START_NAVIGATION",
                        "destinationId": destination["id"],
                    }
                )
                if asks_about_gate or demo_flight_id is not None:
                    sources.append(flight_source())
                reply = (
                    f'Mock mode resolved {destination["name"]} against the '
                    "illustrative demo map. The START_NAVIGATION action is a "
                    "request for client-side validation; no route has started."
                )
        else:
            reply = (
                "Mock mode could not match this message to a fixture "
                "destination or the seeded demo flight. No live provider was "
                "called and no action was returned."
            )

    return {
        "id": response_id,
        "contractVersion": "1.0.0",
        "mode": "mock",
        "message": reply,
        "actions": actions,
        "sources": sources,
        "createdAt": utc_now(),
    }


def lookup_destinations(query: str) -> dict[str, Any]:
    results: list[dict[str, str]] = []
    for destination in DEMO_MAP["destinations"]:
        candidates = [destination["name"], *destination["aliases"]]
        matched_alias = next(
            (
                candidate
                for candidate in candidates
                if _contains_phrase(query, candidate)
            ),
            None,
        )
        if matched_alias is not None:
            results.append(
                {
                    "id": destination["id"],
                    "name": destination["name"],
                    "category": destination["category"],
                    "nodeId": destination["nodeId"],
                    "matchedAlias": matched_alias,
                }
            )

    return {
        "contractVersion": "1.0.0",
        "query": query,
        "status": "match" if results else "no_match",
        "results": results[:10],
        "sources": [map_source()],
        "generatedAt": utc_now(),
    }
