from __future__ import annotations

import hashlib
import re
import unicodedata
from datetime import UTC, datetime
from typing import Any

from .data import (
    DEMO_FLIGHT,
    DESTINATIONS_BY_ID,
    DEMO_MAP,
    flight_source,
    map_source,
)


COMBINING_MARKS = re.compile(r"[\u0300-\u036f]")

STOP_PHRASES = (
    "stop navigation",
    "cancel navigation",
    "stop route",
    "end navigation",
    "cancel route",
    "zruš trasu",
    "zrus trasu",
    "zrušiť trasu",
    "zrusit trasu",
    "zastav navigáciu",
    "zastav navigaciu",
    "ukonči navigáciu",
    "ukonci navigaciu",
)

COMMAND_PHRASES = (
    "take me to",
    "take me",
    "navigate to",
    "navigate me to",
    "walk me to",
    "guide me to",
    "start navigation to",
    "route me to",
    "change my route to",
    "change route to",
    "change my destination to",
    "change destination to",
    "set destination to",
    "set my destination to",
    "reroute to",
    "redirect me to",
    "switch route to",
    "switch to",
    "vezmi ma k",
    "vezmi ma",
    "naviguj ma k",
    "naviguj ma",
    "preveď ma k",
    "preved ma k",
    "zmeň mi trasu na",
    "zmen mi trasu na",
    "zmeň trasu na",
    "zmen trasu na",
    "zmeň cieľ na",
    "zmen ciel na",
    "prepočítaj trasu na",
    "prepocitaj trasu na",
    "prepni ma na",
    "prepni trasu na",
    "choď k",
    "chod k",
    "choď do",
    "chod do",
)

INFO_PHRASES = (
    "where is",
    "where are",
    "where can",
    "which gate",
    "what is",
    "how do i get",
    "how can i get",
    "kde je",
    "kde sú",
    "kde su",
    "kde sa nachádza",
    "kde sa nachadza",
    "ktorá brána",
    "ktora brana",
    "ako sa dostanem",
    "ako sa dostanem",
    "čo je",
    "co je",
)

GENERIC_CATEGORY_ALIASES = {
    "gate": (
        "gate",
        "gates",
        "brána",
        "brana",
        "brány",
        "brany",
        "bráne",
        "brane",
    ),
    "pharmacy": (
        "pharmacy",
        "chemist",
        "drugstore",
        "lekáreň",
        "lekaren",
        "lekárne",
        "lekarne",
    ),
    "restroom": (
        "restroom",
        "toilet",
        "toilets",
        "washroom",
        "bathroom",
        "wc",
        "toaleta",
        "toalety",
        "záchod",
        "zachod",
    ),
    "help-desk": (
        "help desk",
        "information",
        "information desk",
        "info",
        "informácie",
        "informacie",
        "pomoc",
    ),
}

GENERIC_QUERY_STOP_WORDS = frozenset(
    {
        "a",
        "an",
        "the",
        "to",
        "take",
        "me",
        "go",
        "walk",
        "guide",
        "navigate",
        "change",
        "set",
        "switch",
        "reroute",
        "my",
        "route",
        "destination",
        "please",
        "and",
        "where",
        "is",
        "are",
        "what",
        "which",
        "kde",
        "je",
        "su",
        "ktora",
        "aky",
        "aka",
        "k",
        "na",
        "do",
        "vezmi",
        "ma",
        "mi",
        "trasu",
        "zmen",
        "prepni",
        "naviguj",
        "preved",
        "prosim",
    }
)


def _is_bare_category_query(message: str, alias: str) -> bool:
    query_tokens = [
        token
        for token in _normalize(message).split()
        if token and token not in GENERIC_QUERY_STOP_WORDS
    ]
    alias_tokens = _normalize(alias).split()
    return query_tokens == alias_tokens


SLK_MARKERS = frozenset(
    {
        "kde",
        "je",
        "som",
        "chcem",
        "potrebujem",
        "vezmi",
        "ma",
        "mi",
        "trasu",
        "trasa",
        "brána",
        "brana",
        "brane",
        "toaleta",
        "toalety",
        "lekáreň",
        "lekaren",
        "zmeň",
        "zmen",
        "zruš",
        "zrus",
        "prosím",
        "prosim",
        "naviguj",
        "preveď",
        "preved",
        "choď",
        "chod",
    }
)


def utc_now() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _fold(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value.casefold())
    return COMBINING_MARKS.sub("", normalized)


def _normalize(value: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", _fold(value)))


def _contains_phrase(message: str, phrase: str) -> bool:
    normalized_message = f" {_normalize(message)} "
    normalized_phrase = f" {_normalize(phrase)} "
    return bool(normalized_phrase.strip()) and normalized_phrase in (
        normalized_message
    )


def detect_language(message: str) -> str:
    tokens = set(_normalize(message).split())
    return "sk" if len(tokens & SLK_MARKERS) > 0 else "en"


def _pick(language: str, english: str, slovak: str) -> str:
    return slovak if language == "sk" else english


def _is_information_question(message: str) -> bool:
    return any(_contains_phrase(message, phrase) for phrase in INFO_PHRASES)


def _is_navigation_command(message: str) -> bool:
    return any(
        _contains_phrase(message, phrase) for phrase in COMMAND_PHRASES
    )


def _is_stop_command(message: str) -> bool:
    return any(_contains_phrase(message, phrase) for phrase in STOP_PHRASES)


def _destination_candidates(message: str) -> list[dict[str, Any]]:
    candidates: list[tuple[str, dict[str, Any]]] = []
    for destination in DEMO_MAP["destinations"]:
        candidates.append((destination["name"], destination))
        candidates.extend(
            (alias, destination) for alias in destination["aliases"]
        )

    matched: list[dict[str, Any]] = []
    seen: set[str] = set()
    for phrase, destination in sorted(
        candidates, key=lambda item: len(item[0]), reverse=True
    ):
        if destination["id"] in seen:
            continue
        if _contains_phrase(message, phrase):
            seen.add(destination["id"])
            matched.append(destination)

    if matched:
        return matched

    for destination in DEMO_MAP["destinations"]:
        aliases = GENERIC_CATEGORY_ALIASES.get(destination["category"], ())
        if any(
            _is_bare_category_query(message, alias)
            for alias in aliases
        ):
            matched.append(destination)
    return matched


def resolve_destination(message: str) -> dict[str, Any] | None:
    matches = _destination_candidates(message)
    return matches[0] if len(matches) == 1 else None


def _destination_location_hint(destination: dict[str, Any]) -> str | None:
    nodes_by_id = {node["id"]: node for node in DEMO_MAP["nodes"]}
    node_id = destination["nodeId"]
    landmarks: list[str] = []
    for edge in DEMO_MAP["edges"]:
        if edge.get("closed"):
            continue
        other_id = (
            edge["to"]
            if edge["from"] == node_id
            else edge["from"]
            if edge["to"] == node_id
            else None
        )
        if other_id is None:
            continue
        other = nodes_by_id.get(other_id)
        if other is not None:
            landmarks.append(other.get("name") or other_id)
    return landmarks[0] if landmarks else None


def mock_chat_response(
    message: str,
    demo_flight_id: str | None = None,
) -> dict[str, Any]:
    response_id = "chat-mock-" + hashlib.sha256(
        _normalize(message).encode("utf-8")
    ).hexdigest()[:12]
    language = detect_language(message)
    actions: list[dict[str, str]] = []
    sources = [map_source()]

    seeded_flight = DEMO_FLIGHT["flight"]
    seeded_flight_id = seeded_flight["id"]
    seeded_gate = DESTINATIONS_BY_ID.get(seeded_flight["gateDestinationId"])

    if _is_stop_command(message):
        actions.append({"type": "STOP_NAVIGATION"})
        reply = _pick(
            language,
            "Navigation stopped.",
            "Navigácia bola ukončená.",
        )
    else:
        command = _is_navigation_command(message)
        information = _is_information_question(message)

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
                "môj let",
                "moj let",
                "stav letu",
                "let mešká",
                "let meska",
                "let zrušený",
                "let zruseny",
            )
        )
        asks_about_gate = any(
            _contains_phrase(message, phrase)
            for phrase in (
                "my gate",
                "where is my gate",
                "which gate",
                "gate status",
                "moja brána",
                "moja brana",
                "moj gate",
                "ktorá brána",
                "ktora brana",
            )
        ) or (
            demo_flight_id is not None and _contains_phrase(message, "gate")
        )
        unknown_flight_context = (
            demo_flight_id is not None
            and demo_flight_id != seeded_flight_id
            and (asks_about_status or asks_about_gate)
        )

        matches = _destination_candidates(message)
        if not matches and (asks_about_gate or command):
            if seeded_gate is not None and (
                asks_about_gate or _contains_phrase(message, "my gate")
            ):
                matches = [seeded_gate]

        if unknown_flight_context:
            reply = _pick(
                language,
                f'No data is available for demo flight "{demo_flight_id}"; '
                "its gate and status are unknown.",
                f'Pre demo let "{demo_flight_id}" nemám údaje; '
                "brána ani stav nie sú známe.",
            )
        elif command:
            if len(matches) > 1:
                names = ", ".join(destination["name"] for destination in matches)
                reply = _pick(
                    language,
                    f"Which destination did you mean: {names}?",
                    f"Ktorý cieľ ste mysleli: {names}?",
                )
            elif len(matches) == 1:
                destination = matches[0]
                actions.append(
                    {
                        "type": "START_NAVIGATION",
                        "destinationId": destination["id"],
                    }
                )
                reply = _pick(
                    language,
                    f"Navigation target set to {destination['name']}. "
                    "The route uses the synthetic demo graph.",
                    f"Cieľ navigácie je {destination['name']}. "
                    "Trasa používa syntetickú demo mapu.",
                )
            else:
                reply = _pick(
                    language,
                    "That destination is not in the demo navigation data, so no route was changed.",
                    "Tento cieľ nie je v demo navigačných dátach, preto sa trasa nezmenila.",
                )
        elif asks_about_status and not information:
            sources.append(flight_source())
            reply = _pick(
                language,
                f"{seeded_flight_id} is a synthetic "
                f"{seeded_flight['status'].replace('_', ' ')} demo flight "
                f"assigned to {seeded_gate['name'] if seeded_gate else 'Gate A1'}. "
                "Live flight data is not connected.",
                f"{seeded_flight_id} je syntetický demo let so stavom "
                f"{seeded_flight['status'].replace('_', ' ')} "
                f"a bránou {seeded_gate['name'] if seeded_gate else 'Gate A1'}. "
                "Živé letové údaje nie sú pripojené.",
            )
        elif len(matches) > 1:
            names = ", ".join(destination["name"] for destination in matches)
            reply = _pick(
                language,
                f"Which destination did you mean: {names}?",
                f"Ktorý cieľ ste mysleli: {names}?",
            )
        elif len(matches) == 1:
            destination = matches[0]
            landmark = _destination_location_hint(destination)
            if landmark:
                reply = _pick(
                    language,
                    f"{destination['name']} is near {landmark} in the "
                    "illustrative demo graph. This is synthetic demo data, "
                    "not a verified terminal route.",
                    f"{destination['name']} je pri {landmark} v ilustračnej "
                    "demo mape. Ide o syntetické demo údaje, nie overenú trasu "
                    "terminálu.",
                )
            else:
                reply = _pick(
                    language,
                    f"{destination['name']} is in the illustrative demo graph. "
                    "This is synthetic demo data, not a verified terminal route.",
                    f"{destination['name']} je v ilustračnej demo mape. "
                    "Ide o syntetické demo údaje, nie overenú trasu terminálu.",
                )
        elif asks_about_status:
            sources.append(flight_source())
            reply = _pick(
                language,
                f"{seeded_flight_id} is a synthetic "
                f"{seeded_flight['status'].replace('_', ' ')} demo flight "
                f"assigned to {seeded_gate['name'] if seeded_gate else 'Gate A1'}. "
                "Live flight data is not connected.",
                f"{seeded_flight_id} je syntetický demo let so stavom "
                f"{seeded_flight['status'].replace('_', ' ')} "
                f"a bránou {seeded_gate['name'] if seeded_gate else 'Gate A1'}. "
                "Živé letové údaje nie sú pripojené.",
            )
        else:
            reply = _pick(
                language,
                "I could not match that to a demo destination. No navigation "
                "action was created.",
                "Toto sa nepodarilo priradiť k demo cieľu. Navigačná akcia "
                "nebola vytvorená.",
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
