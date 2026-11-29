from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
import json
import math
import os
import re
import threading
from typing import Any
from uuid import uuid4

import httpx

from .contracts import validate_contract
from .data import (
    DEMO_AIRPORT_INFO,
    DEMO_FLIGHT,
    DESTINATIONS_BY_ID,
    DEMO_MAP,
    airport_guidance_source,
    flight_source,
    map_source,
)
from .mock_assistant import utc_now


DEFAULT_PROVIDER = "perun"
DEFAULT_PERUN_BASE_URL = "https://api.telit-hackathon2026.com/v1"
DEFAULT_MODEL = "deepseek-v4.1-flash"
DEFAULT_TIMEOUT_SECONDS = 20.0
MAX_TIMEOUT_SECONDS = 60.0
DEFAULT_MAX_TOOL_ITERATIONS = 4
MAX_TOOL_ITERATIONS = 8
MAX_MESSAGE_LENGTH = 2000
SUPPORTED_PROVIDERS = frozenset({"perun", "openai", "openai-compatible"})

SYSTEM_PROMPT = (
    "You are AeroLens, an indoor airport assistant running on synthetic demo "
    "data (DEMO_MAP and the DEMO-100 flight).\n"
    "Rules:\n"
    "- Use the provided tools to look up destinations, flights, and airport "
    "guidance. Never invent gates, flight statuses, walking times, or "
    "coordinates.\n"
    "- Always call find_destination before start_navigation when you are "
    "unsure of the exact destinationId, and only pass IDs returned by tools.\n"
    "- When the user asks to go to a known place OR asks where a single "
    "known destination is (for example 'Where is Gate A1?'), call "
    "find_destination, call start_navigation with that destinationId, and "
    "describe its location using only the nodeName and adjacentLandmarks "
    "returned by the tool.\n"
    "- Never claim navigation has already started. Say the navigation request "
    "is ready for client-side validation and confirmation.\n"
    "- Answer concisely in plain text without Markdown formatting (no **, _, "
    "or backticks), in the user's language, and mention that the data is "
    "synthetic demo data."
)


class LiveProviderError(Exception):
    def __init__(self, status_code: int, code: str, message: str) -> None:
        self.status_code = status_code
        self.code = code
        self.message = message
        super().__init__(message)


@dataclass(frozen=True)
class LlmSettings:
    provider: str
    base_url: str
    api_key: str
    model: str
    timeout_seconds: float
    max_tool_iterations: int

    @classmethod
    def from_env(cls) -> LlmSettings:
        provider = (
            os.getenv("AEROLENS_LLM_PROVIDER", DEFAULT_PROVIDER).strip().lower()
            or DEFAULT_PROVIDER
        )
        if provider not in SUPPORTED_PROVIDERS:
            raise LiveProviderError(
                503,
                "INTERNAL_ERROR",
                "The configured LLM provider is not supported.",
            )

        api_key = os.getenv("AEROLENS_LLM_API_KEY", "").strip()
        if not api_key:
            api_key = os.getenv("PERUN_API_KEY", "").strip()
        if not api_key:
            raise LiveProviderError(
                503,
                "INTERNAL_ERROR",
                "Live assistant credentials are not configured on the server.",
            )

        base_url = os.getenv("AEROLENS_LLM_BASE_URL", "").strip()
        if not base_url and provider == DEFAULT_PROVIDER:
            base_url = DEFAULT_PERUN_BASE_URL
        base_url = base_url.rstrip("/")
        if not base_url:
            raise LiveProviderError(
                503,
                "INTERNAL_ERROR",
                "Live assistant endpoint URL is not configured on the server.",
            )

        model = (
            os.getenv("AEROLENS_LLM_MODEL", DEFAULT_MODEL).strip()
            or DEFAULT_MODEL
        )

        timeout_seconds = _parse_timeout_seconds(
            os.getenv("AEROLENS_LLM_TIMEOUT_SECONDS", "")
        )
        max_tool_iterations = _parse_max_tool_iterations(
            os.getenv("AEROLENS_LLM_MAX_TOOL_ITERATIONS", "")
        )

        return cls(
            provider=provider,
            base_url=base_url,
            api_key=api_key,
            model=model,
            timeout_seconds=timeout_seconds,
            max_tool_iterations=max_tool_iterations,
        )


def _parse_timeout_seconds(raw: str) -> float:
    if not raw.strip():
        return DEFAULT_TIMEOUT_SECONDS
    try:
        value = float(raw.strip())
    except ValueError:
        return DEFAULT_TIMEOUT_SECONDS
    if not math.isfinite(value) or value <= 0:
        return DEFAULT_TIMEOUT_SECONDS
    return min(value, MAX_TIMEOUT_SECONDS)


def _parse_max_tool_iterations(raw: str) -> int:
    if not raw.strip():
        return DEFAULT_MAX_TOOL_ITERATIONS
    try:
        value = int(raw.strip())
    except ValueError:
        return DEFAULT_MAX_TOOL_ITERATIONS
    return max(1, min(MAX_TOOL_ITERATIONS, value))


class ConversationStore:
    def __init__(
        self,
        max_conversations: int = 200,
        max_messages: int = 20,
    ) -> None:
        self._max_conversations = max(1, max_conversations)
        self._max_messages = max(2, max_messages)
        self._conversations: OrderedDict[str, list[dict[str, str]]] = (
            OrderedDict()
        )
        self._lock = threading.Lock()

    def get_history(self, conversation_id: str) -> list[dict[str, str]]:
        with self._lock:
            history = self._conversations.get(conversation_id, [])
            return [dict(entry) for entry in history]

    def append_turn(
        self,
        conversation_id: str,
        user_message: str,
        assistant_message: str,
    ) -> None:
        with self._lock:
            history = self._conversations.pop(conversation_id, [])
            history.append({"role": "user", "content": user_message})
            history.append({"role": "assistant", "content": assistant_message})
            self._conversations[conversation_id] = history[
                -self._max_messages :
            ]
            while len(self._conversations) > self._max_conversations:
                self._conversations.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._conversations.clear()


CONVERSATION_STORE = ConversationStore()


def clear_conversation_history() -> None:
    CONVERSATION_STORE.clear()


TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "find_destination",
            "description": (
                "Search the synthetic demo map for destinations using English "
                "keywords (name, alias, category like 'gate', 'pharmacy', "
                "'restroom', 'help-desk') or pass 'all' to list all places. "
                "Use this before starting navigation."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": (
                            "Destination name, alias, category, or one of "
                            "'all', 'list', 'destinations'."
                        ),
                    }
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_flight_info",
            "description": (
                "Look up the synthetic DEMO-100 flight. No live flight feed "
                "is connected."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "flight_id": {
                        "type": "string",
                        "description": (
                            "Flight identifier; defaults to the active demo "
                            "flight."
                        ),
                    }
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_airport_information",
            "description": (
                "Return synthetic airport guidance. No live airport or "
                "regulator feed is connected."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Airport question or topic.",
                    }
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "start_navigation",
            "description": (
                "Stage a START_NAVIGATION action for client-side validation. "
                "Only use destinationId values returned by find_destination."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "destination_id": {
                        "type": "string",
                        "description": "Known destinationId from the demo map.",
                    }
                },
                "required": ["destination_id"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "stop_navigation",
            "description": (
                "Stage a STOP_NAVIGATION action for client-side validation."
            ),
            "parameters": {
                "type": "object",
                "properties": {},
                "additionalProperties": False,
            },
        },
    },
]


class _ToolSession:
    def __init__(self, demo_flight_id: str | None) -> None:
        self.demo_flight_id = demo_flight_id
        self.sources: list[dict[str, Any]] = []
        self.staged_action: dict[str, str] | None = None


def _normalize(value: str) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", value.casefold()))


def _contains_phrase(message: str, phrase: str) -> bool:
    normalized_message = f" {_normalize(message)} "
    normalized_phrase = f" {_normalize(phrase)} "
    return bool(normalized_phrase.strip()) and normalized_phrase in (
        normalized_message
    )


def _destination_summary(destination: dict[str, Any]) -> dict[str, Any]:
    nodes_by_id = {node["id"]: node for node in DEMO_MAP["nodes"]}
    node_id = destination["nodeId"]
    node = nodes_by_id.get(node_id, {})
    adjacent_landmarks: list[str] = []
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
        other_node = nodes_by_id.get(other_id)
        if other_node is not None:
            adjacent_landmarks.append(other_node.get("name") or other_id)
    return {
        "id": destination["id"],
        "name": destination["name"],
        "category": destination["category"],
        "nodeId": node_id,
        "nodeName": node.get("name") or node_id,
        "adjacentLandmarks": adjacent_landmarks,
    }


def find_destination(
    query: str,
    session: _ToolSession | None = None,
) -> dict[str, Any]:
    source = map_source()
    if session is not None:
        session.sources.append(source)
    if _normalize(query) in {"all", "list", "destinations"}:
        results = [
            _destination_summary(destination)
            for destination in DEMO_MAP["destinations"]
        ]
        return {
            "query": query,
            "status": "match",
            "results": results,
            "synthetic": True,
            "note": "Results come from the illustrative demo map.",
        }

    candidates: list[tuple[str, dict[str, Any]]] = []
    for destination in DEMO_MAP["destinations"]:
        candidates.append((destination["name"], destination))
        candidates.append((destination["category"], destination))
        candidates.extend(
            (alias, destination) for alias in destination["aliases"]
        )

    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for phrase, destination in sorted(
        candidates, key=lambda item: len(item[0]), reverse=True
    ):
        if destination["id"] in seen or not _contains_phrase(query, phrase):
            continue
        seen.add(destination["id"])
        results.append(
            {
                **_destination_summary(destination),
                "matchedAlias": phrase,
            }
        )

    return {
        "query": query,
        "status": "match" if results else "no_match",
        "results": results[:10],
        "synthetic": True,
        "note": (
            "Results come from the illustrative demo map."
            if results
            else "No match for this query; try query='all' to list all demo destinations."
        ),
    }


def get_flight_info(
    flight_id: str | None = None,
    session: _ToolSession | None = None,
) -> dict[str, Any]:
    seeded_flight = DEMO_FLIGHT["flight"]
    active_demo_flight_id = session.demo_flight_id if session else None
    requested_id = (flight_id or "").strip() or (
        active_demo_flight_id or seeded_flight["id"]
    )
    if requested_id != seeded_flight["id"]:
        return {
            "found": False,
            "flightId": requested_id,
            "note": "No live flight feed is connected; unknown flight.",
        }

    source = flight_source()
    if session is not None:
        session.sources.append(source)
    return {
        "found": True,
        "flightId": seeded_flight["id"],
        "flightNumber": seeded_flight["flightNumber"],
        "status": seeded_flight["status"],
        "gateDestinationId": seeded_flight["gateDestinationId"],
        "scheduledDepartureAt": seeded_flight["scheduledDepartureAt"],
        "synthetic": True,
        "note": "Synthetic demo flight; live flight data is not connected.",
    }


def get_airport_information(
    query: str,
    session: _ToolSession | None = None,
) -> dict[str, Any]:
    source = airport_guidance_source()
    if session is not None:
        session.sources.append(source)
    return {
        "query": query,
        "answer": DEMO_AIRPORT_INFO["answer"],
        "synthetic": True,
        "note": (
            "Live airport and regulator feeds are not connected yet; this "
            "guidance is synthetic and illustrative."
        ),
    }


def start_navigation(
    destination_id: str,
    session: _ToolSession | None = None,
) -> dict[str, Any]:
    if destination_id not in DESTINATIONS_BY_ID:
        return {
            "accepted": False,
            "error": "Unknown destinationId",
            "validDestinationIds": list(DESTINATIONS_BY_ID.keys()),
        }

    action = {"type": "START_NAVIGATION", "destinationId": destination_id}
    if session is not None:
        session.staged_action = action
    return {
        "accepted": True,
        "action": action,
        "note": "Client must validate and confirm before starting.",
    }


def stop_navigation(session: _ToolSession | None = None) -> dict[str, Any]:
    action = {"type": "STOP_NAVIGATION"}
    if session is not None:
        session.staged_action = action
    return {"accepted": True, "action": action}


def _execute_tool(
    name: str,
    arguments: dict[str, Any],
    session: _ToolSession,
) -> dict[str, Any]:
    if name == "find_destination":
        return find_destination(str(arguments.get("query", "")), session)
    if name == "get_flight_info":
        raw_flight_id = arguments.get("flight_id")
        flight_id = (
            str(raw_flight_id).strip()
            if isinstance(raw_flight_id, str)
            else None
        )
        return get_flight_info(flight_id, session)
    if name == "get_airport_information":
        return get_airport_information(
            str(arguments.get("query", "")), session
        )
    if name == "start_navigation":
        return start_navigation(
            str(arguments.get("destination_id", "")), session
        )
    if name == "stop_navigation":
        return stop_navigation(session)
    return {"accepted": False, "error": f"Unknown tool: {name}"}


def _dedupe_sources(sources: list[dict[str, Any]]) -> list[dict[str, Any]]:
    deduped: list[dict[str, Any]] = []
    seen: set[str] = set()
    for source in sources:
        identifier = str(source.get("id", ""))
        if identifier in seen:
            continue
        seen.add(identifier)
        deduped.append(source)
    return deduped


def _context_block(
    demo_flight_id: str | None,
    calibrated_position: dict[str, Any] | None,
) -> str | None:
    context: dict[str, Any] = {}
    if demo_flight_id:
        context["demoFlightId"] = demo_flight_id
    if calibrated_position:
        map_position = calibrated_position.get("mapPosition") or {}
        validity = calibrated_position.get("validity") or {}
        context["calibratedPosition"] = {
            "floorId": calibrated_position.get("floorId"),
            "mapPosition": {
                "x": map_position.get("x"),
                "z": map_position.get("z"),
            },
            "validity": {
                "valid": validity.get("valid"),
                "trackingState": validity.get("trackingState"),
            },
        }
    if not context:
        return None
    return (
        "Current request context (not part of the saved user message): "
        + json.dumps(context, ensure_ascii=False, sort_keys=True)
    )


def _request_completion(
    client: httpx.Client,
    settings: LlmSettings,
    messages: list[dict[str, Any]],
) -> dict[str, Any]:
    payload = {
        "model": settings.model,
        "messages": messages,
        "tools": TOOLS,
        "tool_choice": "auto",
    }
    headers = {
        "Authorization": f"Bearer {settings.api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    try:
        response = client.post(
            f"{settings.base_url}/chat/completions",
            json=payload,
            headers=headers,
        )
    except httpx.TimeoutException as exc:
        raise LiveProviderError(
            504,
            "INTERNAL_ERROR",
            "The assistant provider timed out before completing the request.",
        ) from exc
    except httpx.HTTPError as exc:
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "Could not reach the assistant provider.",
        ) from exc

    status_code = response.status_code
    if status_code in (401, 403):
        raise LiveProviderError(
            503,
            "INTERNAL_ERROR",
            "The assistant provider rejected the server credentials.",
        )
    if status_code == 429:
        raise LiveProviderError(
            503,
            "INTERNAL_ERROR",
            "The assistant provider is rate limiting requests; try again shortly.",
        )
    if status_code >= 500:
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "The assistant provider returned an upstream error.",
        )
    if status_code < 200 or status_code >= 300:
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "The assistant provider rejected the request.",
        )

    try:
        data = response.json()
    except ValueError as exc:
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "The assistant provider returned an invalid JSON response.",
        ) from exc

    if not isinstance(data, dict):
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "The assistant provider returned an invalid response.",
        )
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "The assistant provider returned no choices.",
        )
    choice = choices[0]
    message = choice.get("message") if isinstance(choice, dict) else None
    if not isinstance(message, dict):
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "The assistant provider returned no message.",
        )
    return message


def _parse_tool_arguments(raw_arguments: Any) -> dict[str, Any] | None:
    if isinstance(raw_arguments, dict):
        return raw_arguments
    if not isinstance(raw_arguments, str) or not raw_arguments.strip():
        return {}
    try:
        parsed = json.loads(raw_arguments)
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def live_chat_response(
    message: str,
    demo_flight_id: str | None = None,
    conversation_id: str | None = None,
    calibrated_position: dict[str, Any] | None = None,
    http_client: httpx.Client | None = None,
    settings: LlmSettings | None = None,
    conversation_store: ConversationStore | None = None,
) -> dict[str, Any]:
    active_settings = settings or LlmSettings.from_env()
    store = conversation_store or CONVERSATION_STORE
    session = _ToolSession(demo_flight_id)

    stored_conversation_id = (
        conversation_id.strip() if conversation_id else ""
    )

    system_content = SYSTEM_PROMPT
    context = _context_block(demo_flight_id, calibrated_position)
    if context is not None:
        system_content = f"{SYSTEM_PROMPT}\n\n{context}"

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_content}
    ]
    if stored_conversation_id:
        messages.extend(store.get_history(stored_conversation_id))
    messages.append({"role": "user", "content": message})

    client = http_client or httpx.Client(
        timeout=active_settings.timeout_seconds
    )
    close_client = http_client is None
    final_text: str | None = None
    try:
        for _ in range(active_settings.max_tool_iterations):
            reply = _request_completion(client, active_settings, messages)
            tool_calls = reply.get("tool_calls") or []
            if isinstance(tool_calls, list) and tool_calls:
                assistant_entry: dict[str, Any] = {
                    "role": "assistant",
                    "content": reply.get("content") or "",
                    "tool_calls": tool_calls,
                }
                messages.append(assistant_entry)
                for tool_call in tool_calls:
                    function = (
                        tool_call.get("function")
                        if isinstance(tool_call, dict)
                        else None
                    )
                    name = (
                        str(function.get("name", ""))
                        if isinstance(function, dict)
                        else ""
                    )
                    tool_call_id = (
                        str(tool_call.get("id", ""))
                        if isinstance(tool_call, dict)
                        else ""
                    )
                    arguments = _parse_tool_arguments(
                        function.get("arguments") if isinstance(function, dict) else None
                    )
                    if arguments is None:
                        result: dict[str, Any] = {
                            "accepted": False,
                            "error": "Tool arguments must be a valid JSON object.",
                        }
                    else:
                        result = _execute_tool(name, arguments, session)
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": tool_call_id,
                            "content": json.dumps(result, ensure_ascii=False),
                        }
                    )
                continue

            content = reply.get("content")
            if isinstance(content, str) and content.strip():
                final_text = content.strip()
                break
            if session.staged_action is not None:
                final_text = (
                    "The navigation request is ready for client-side "
                    "validation and confirmation."
                )
                break
    finally:
        if close_client:
            client.close()

    if final_text is None:
        raise LiveProviderError(
            502,
            "INTERNAL_ERROR",
            "The assistant exceeded the maximum tool-call steps.",
        )

    actions: list[dict[str, Any]] = []
    if session.staged_action is not None:
        issues = validate_contract("action", session.staged_action)
        if issues:
            raise LiveProviderError(
                502,
                "CONTRACT_VALIDATION_FAILED",
                "The assistant produced an invalid navigation action.",
            )
        actions.append(session.staged_action)

    final_text = final_text[:MAX_MESSAGE_LENGTH]

    sources = _dedupe_sources([map_source(), *session.sources])

    if stored_conversation_id:
        store.append_turn(stored_conversation_id, message, final_text)

    return {
        "id": f"chat-live-{uuid4().hex[:12]}",
        "contractVersion": "1.0.0",
        "mode": "live",
        "message": final_text,
        "actions": actions,
        "sources": sources,
        "createdAt": utc_now(),
    }
