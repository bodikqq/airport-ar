from __future__ import annotations

import copy
import json
from pathlib import Path
import re

import httpx
import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.contracts import CONTRACT_VERSION, validate_contract
from app.llm_provider import clear_conversation_history
from app.main import app


client = TestClient(app)
TEST_API_KEY = "sk-test-secret-1234567890"


@pytest.fixture(autouse=True)
def reset_conversation_history() -> None:
    clear_conversation_history()
    yield
    clear_conversation_history()


FIXTURES = Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "v1"


def fixture(name: str) -> dict:
    with (FIXTURES / name).open(encoding="utf-8") as fixture_file:
        return json.load(fixture_file)


def test_health_and_map_round_trip() -> None:
    health = client.get("/api/v1/health")
    assert health.status_code == 200
    assert health.json()["contractVersion"] == CONTRACT_VERSION
    assert health.json()["mode"] == "mock"

    response = client.get("/api/v1/map")
    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("map", payload) == []
    assert len(payload["destinations"]) >= 3
    assert payload["geometryStatus"] == "illustrative"
    assert payload["sources"][0]["synthetic"] is True


def test_known_destination_lookup_and_no_match_are_distinct() -> None:
    match = client.get(
        "/api/v1/destinations/lookup",
        params={"query": "chemist"},
    )
    assert match.status_code == 200
    assert match.json()["status"] == "match"
    assert match.json()["results"][0]["id"] == "pharmacy"

    no_match = client.get(
        "/api/v1/destinations/lookup",
        params={"query": "lost luggage"},
    )
    assert no_match.status_code == 200
    assert no_match.json()["status"] == "no_match"
    assert no_match.json()["results"] == []


def test_destination_lookup_matches_whole_phrases_and_known_aliases() -> None:
    for query in ("Gate A10", "A10"):
        response = client.get(
            "/api/v1/destinations/lookup",
            params={"query": query},
        )
        assert response.status_code == 200
        assert response.json()["status"] == "no_match"
        assert response.json()["results"] == []

    known = {
        "Gate A1": "gate-a1",
        "chemist": "pharmacy",
    }
    for query, destination_id in known.items():
        response = client.get(
            "/api/v1/destinations/lookup",
            params={"query": query},
        )
        assert response.status_code == 200
        assert response.json()["status"] == "match"
        assert response.json()["results"][0]["id"] == destination_id


def test_malformed_lookup_returns_structured_error() -> None:
    response = client.get("/api/v1/destinations/lookup", params={"query": ""})
    assert response.status_code == 422
    payload = response.json()
    assert validate_contract("error", payload) == []
    assert payload["error"]["code"] == "INVALID_REQUEST"
    assert payload["error"]["details"]


def test_mock_chat_answers_info_question_without_navigation() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Where is Gate A1?",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert payload["mode"] == "mock"
    assert payload["actions"] == []
    assert "Gate A1" in payload["message"]
    assert "synthetic" in payload["message"].lower()


def test_mock_chat_stages_explicit_navigation_command() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to Gate A1",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert payload["actions"] == [
        {
            "type": "START_NAVIGATION",
            "destinationId": "gate-a1",
        }
    ]
    assert "synthetic demo graph" in payload["message"].lower()
    assert all("coordinates" not in action for action in payload["actions"])


def test_mock_chat_changes_route_to_a_new_destination() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Change my route to Gate A2",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["actions"] == [
        {
            "type": "START_NAVIGATION",
            "destinationId": "gate-a2",
        }
    ]
    assert "Gate A2" in payload["message"]


def test_mock_chat_handles_slovak_commands_and_questions() -> None:
    command = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Zmeň mi trasu na bránu 2",
        },
    )
    assert command.status_code == 200
    command_payload = command.json()
    assert command_payload["actions"] == [
        {
            "type": "START_NAVIGATION",
            "destinationId": "gate-a2",
        }
    ]
    assert "Cieľ navigácie" in command_payload["message"]

    question = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Kde je brána 2?",
        },
    )
    assert question.status_code == 200
    question_payload = question.json()
    assert question_payload["actions"] == []
    assert "Gate A2" in question_payload["message"]


def test_mock_answers_stay_short_and_keep_key_facts_in_both_languages() -> None:
    for message, fact in (
        ("Where is Gate A2?", "Gate A2"),
        ("Kde je brána 2?", "Gate A2"),
    ):
        response = client.post(
            "/api/v1/assistant/chat",
            json={
                "contractVersion": CONTRACT_VERSION,
                "message": message,
            },
        )
        assert response.status_code == 200
        payload = response.json()
        assert payload["actions"] == []
        assert fact in payload["message"]
        lowered = payload["message"].lower()
        assert "synthetic" in lowered or "syntet" in lowered
        assert "help with anything else" not in lowered
        assert "môžem ešte" not in lowered
        sentences = [
            sentence
            for sentence in re.split(r"(?<=[.!?])\s+", payload["message"])
            if sentence.strip()
        ]
        assert len(sentences) <= 3


def test_mock_chat_asks_for_clarification_on_ambiguous_target() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to the gate",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["actions"] == []
    assert "Which destination" in payload["message"]
    assert "Gate A1" in payload["message"]
    assert "Gate A2" in payload["message"]


def test_mock_chat_keeps_route_for_unknown_target() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Change my route to Gate 9",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["actions"] == []
    assert "not in the demo navigation data" in payload["message"]


def test_mock_chat_resolves_seeded_flight_gate_and_stop() -> None:
    gate = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to my gate",
        },
    )
    assert gate.status_code == 200
    assert gate.json()["actions"][0]["destinationId"] == "gate-a1"

    stop = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Stop navigation",
        },
    )
    assert stop.status_code == 200
    assert stop.json()["actions"] == [{"type": "STOP_NAVIGATION"}]


def test_mock_chat_uses_supplied_known_flight_context() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to my gate",
            "context": {"demoFlightId": "DEMO-100"},
        },
    )
    assert response.status_code == 200
    assert response.json()["actions"] == [
        {
            "type": "START_NAVIGATION",
            "destinationId": "gate-a1",
        }
    ]


def test_mock_chat_does_not_fallback_for_unknown_flight_context() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to my gate",
            "context": {"demoFlightId": "OTHER-42"},
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["actions"] == []
    assert "no data" in payload["message"].lower()
    assert "unknown" in payload["message"].lower()


def test_chat_request_accepts_calibrated_position() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to the pharmacy",
            "calibratedPosition": fixture("demo-calibrated-position.json"),
        },
    )
    assert response.status_code == 200
    assert response.json()["actions"][0]["destinationId"] == "pharmacy"


def test_chat_rejects_claimed_valid_position_without_tracked_state() -> None:
    calibrated = copy.deepcopy(fixture("demo-calibrated-position.json"))
    calibrated["validity"] = {
        "valid": True,
        "trackingState": "lost",
        "reasons": [],
    }
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to the pharmacy",
            "calibratedPosition": calibrated,
        },
    )
    assert response.status_code == 422
    assert validate_contract("error", response.json()) == []
    assert response.json()["error"]["code"] == "INVALID_REQUEST"

    calibrated["validity"] = {
        "valid": False,
        "trackingState": "limited",
        "reasons": ["Tracking is limited."],
    }
    valid_false = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to the pharmacy",
            "calibratedPosition": calibrated,
        },
    )
    assert valid_false.status_code == 200


def test_mock_chat_reports_limitations_without_action() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Can you book me a hotel?",
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["actions"] == []
    assert "could not match" in payload["message"]
    assert payload["sources"][0]["synthetic"] is True


def test_malformed_chat_returns_structured_error() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={"message": "Where is Gate A1?"},
    )
    assert response.status_code == 422
    payload = response.json()
    assert validate_contract("error", payload) == []
    assert payload["error"]["code"] == "INVALID_REQUEST"


def test_chat_rejects_unexpected_coordinates() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Where is Gate A1?",
            "coordinates": [{"x": 1, "z": 2}],
        },
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_REQUEST"


def test_chat_rejects_null_context_before_pydantic_normalization() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Where is Gate A1?",
            "context": None,
        },
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_REQUEST"
    assert response.json()["error"]["details"]


def test_chat_rejects_snake_case_aliases() -> None:
    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contract_version": CONTRACT_VERSION,
            "message": "Where is Gate A1?",
            "context": {"demo_flight_id": "DEMO-100"},
        },
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "INVALID_REQUEST"


def test_chat_rejects_non_finite_calibrated_position_cleanly() -> None:
    calibrated = copy.deepcopy(fixture("demo-calibrated-position.json"))
    calibrated["mapPosition"]["x"] = float("nan")
    request_text = json.dumps(
        {
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to the pharmacy",
            "calibratedPosition": calibrated,
        },
        allow_nan=True,
    )
    response = client.post(
        "/api/v1/assistant/chat",
        content=request_text,
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert validate_contract("error", response.json()) == []
    assert response.json()["error"]["code"] == "INVALID_REQUEST"


def test_chat_rejects_overflowed_json_number_cleanly() -> None:
    calibrated = copy.deepcopy(fixture("demo-calibrated-position.json"))
    calibrated["mapPosition"]["x"] = float("nan")
    request_text = json.dumps(
        {
            "contractVersion": CONTRACT_VERSION,
            "message": "Take me to the pharmacy",
            "calibratedPosition": calibrated,
        },
        allow_nan=True,
    ).replace('"x": NaN', '"x": 1e400', 1)
    response = client.post(
        "/api/v1/assistant/chat",
        content=request_text,
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert validate_contract("error", response.json()) == []
    assert response.json()["error"]["details"][0]["field"].endswith(
        "calibratedPosition.mapPosition.x"
    )


def test_demo_flight_and_unknown_flight() -> None:
    response = client.get("/api/v1/flights/DEMO-100")
    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("flight-info", payload) == []
    assert payload["synthetic"] is True
    assert payload["flight"]["gateDestinationId"] == "gate-a1"

    missing = client.get("/api/v1/flights/NO-404")
    assert missing.status_code == 404
    assert validate_contract("error", missing.json()) == []
    assert missing.json()["error"]["code"] == "FLIGHT_NOT_FOUND"


def test_airport_information_response_is_mock_and_sourced() -> None:
    response = client.get(
        "/api/v1/airport-information",
        params={"query": "Where can I find help?"},
    )
    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("airport-info", payload) == []
    assert payload["synthetic"] is True
    assert payload["sources"][0]["synthetic"] is True
    assert "mock" in payload["answer"].lower()


def test_public_responses_do_not_contain_secret_material() -> None:
    responses = [
        client.get("/api/v1/health"),
        client.get("/api/v1/map"),
        client.post(
            "/api/v1/assistant/chat",
            json={
                "contractVersion": CONTRACT_VERSION,
                "message": "Where is Gate A1?",
            },
        ),
    ]
    serialized = "\n".join(response.text for response in responses)
    lowered = serialized.lower()
    assert "api_key" not in lowered
    assert "apikey" not in lowered
    assert "authorization" not in lowered
    assert re.search(r"\bsk-[A-Za-z0-9_-]{8,}", serialized) is None


def completion_message(message: dict) -> httpx.Response:
    return httpx.Response(
        200,
        json={"choices": [{"index": 0, "message": message}]},
    )


def tool_call_message(*calls: tuple[str, dict]) -> dict:
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {
                "id": f"call_{index}",
                "type": "function",
                "function": {
                    "name": name,
                    "arguments": json.dumps(arguments),
                },
            }
            for index, (name, arguments) in enumerate(calls, start=1)
        ],
    }


def post_chat(
    message: str,
    context: dict | None = None,
) -> httpx.Response:
    body: dict = {
        "contractVersion": CONTRACT_VERSION,
        "message": message,
    }
    if context is not None:
        body["context"] = context
    return client.post("/api/v1/assistant/chat", json=body)


def enable_live(monkeypatch, handler) -> httpx.Client:
    http_client = httpx.Client(transport=httpx.MockTransport(handler))
    original = main_module.live_chat_response

    def live_with_transport(**kwargs):
        return original(**kwargs, http_client=http_client)

    monkeypatch.setenv("AEROLENS_LLM_API_KEY", TEST_API_KEY)
    monkeypatch.setenv("AEROLENS_LLM_PROVIDER", "perun")
    monkeypatch.setenv("AEROLENS_LLM_MAX_TOOL_ITERATIONS", "8")
    monkeypatch.setattr(main_module, "MODE", "live")
    monkeypatch.setattr(main_module, "live_chat_response", live_with_transport)
    return http_client


def assert_structured_error(
    response: httpx.Response,
    status_code: int,
) -> dict:
    assert response.status_code == status_code
    payload = response.json()
    assert validate_contract("error", payload) == []
    assert payload["error"]["code"] == "INTERNAL_ERROR"
    assert response.headers["content-type"].startswith("application/json")
    lowered = response.text.lower()
    assert TEST_API_KEY not in response.text
    assert "authorization" not in lowered
    assert "traceback" not in lowered
    return payload


def test_live_health_reports_live_mode(monkeypatch) -> None:
    monkeypatch.setattr(main_module, "MODE", "live")

    response = client.get("/api/v1/health")

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("health", payload) == []
    assert payload["mode"] == "live"


def test_live_chat_runs_multi_step_tool_calls(monkeypatch) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return completion_message(
                tool_call_message(
                    ("find_destination", {"query": "Gate A1"})
                )
            )
        if len(requests) == 2:
            return completion_message(
                tool_call_message(
                    ("start_navigation", {"destination_id": "gate-a1"})
                )
            )
        return completion_message(
            {
                "role": "assistant",
                "content": (
                    "Gate A1 is on the demo map; the navigation request is "
                    "ready for client-side validation."
                ),
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Where is Gate A1?")
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert payload["mode"] == "live"
    assert payload["actions"] == [
        {"type": "START_NAVIGATION", "destinationId": "gate-a1"}
    ]
    source_ids = [source["id"] for source in payload["sources"]]
    assert source_ids
    assert len(source_ids) == len(set(source_ids))
    assert all(source["synthetic"] is True for source in payload["sources"])

    assert len(requests) == 3
    assert requests[0]["messages"][-1] == {
        "role": "user",
        "content": "Where is Gate A1?",
    }
    assert [
        message["role"] for message in requests[1]["messages"][-2:]
    ] == ["assistant", "tool"]
    assert [
        call["function"]["name"]
        for call in requests[1]["messages"][-2]["tool_calls"]
    ] == ["find_destination"]
    assert [
        call["function"]["name"]
        for call in requests[2]["messages"][-2]["tool_calls"]
    ] == ["start_navigation"]
    assert json.loads(requests[2]["messages"][-1]["content"])["accepted"] is True


def test_live_chat_flight_tool_returns_unavailable_without_inventing_status(
    monkeypatch,
) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return completion_message(
                tool_call_message(
                    ("get_airport_flights", {"direction": "arrivals"})
                )
            )
        return completion_message(
            {
                "role": "assistant",
                "content": (
                    "Live flight data is unavailable. Check the airline or "
                    "Košice Airport for the current board."
                ),
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Is my flight delayed?")
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert "unavailable" in payload["message"].lower()
    assert "delayed" not in payload["message"].lower()

    tool_result = json.loads(requests[1]["messages"][-1]["content"])
    assert tool_result["status"] == "unavailable"
    assert tool_result["flights"] == []
    assert tool_result["provider"]["id"] == "live-flight-disabled"

    flight_sources = [
        source
        for source in payload["sources"]
        if source["id"] == "flight-live-flight-disabled"
    ]
    assert flight_sources
    assert flight_sources[0]["dataNature"] == "live"
    assert flight_sources[0]["retrievalStatus"] == "unavailable"


def test_live_chat_preserves_a_detailed_answer_when_requested(monkeypatch) -> None:
    detailed = (
        "Check the operating carrier first. Confirm the fare family and the "
        "ticket conditions. Then compare the baggage and check-in rules. "
        "Finally verify the departure date, because the answer can change."
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return completion_message(
            {"role": "assistant", "content": detailed}
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Please explain all the steps in detail.")
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert payload["message"] == detailed
    assert payload["actions"] == []
    assert payload["sources"]
    assert "src-" not in payload["message"]
    assert detailed.count(". ") >= 3


def test_live_chat_preserves_history_per_conversation(monkeypatch) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return completion_message(
            {
                "role": "assistant",
                "content": f"live reply {len(requests)}",
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        first = post_chat(
            "Where is Gate A1?",
            {"conversationId": "conv-history"},
        )
        second = post_chat(
            "Take me to the pharmacy",
            {"conversationId": "conv-history"},
        )
        no_context = post_chat("Take me to the pharmacy")
        other = post_chat(
            "Take me to the pharmacy",
            {"conversationId": "conv-other"},
        )
    finally:
        http_client.close()

    assert first.status_code == 200
    assert second.status_code == 200
    assert no_context.status_code == 200
    assert other.status_code == 200

    second_contents = [
        message.get("content") for message in requests[1]["messages"]
    ]
    assert "Where is Gate A1?" in second_contents
    assert "live reply 1" in second_contents
    assert requests[1]["messages"][-1] == {
        "role": "user",
        "content": "Take me to the pharmacy",
    }

    for unrelated in (requests[2], requests[3]):
        contents = [message.get("content") for message in unrelated["messages"]]
        assert "Where is Gate A1?" not in contents
        assert "live reply 1" not in contents


def test_live_chat_never_emits_navigation_for_unknown_destination(
    monkeypatch,
) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return completion_message(
                tool_call_message(
                    ("start_navigation", {"destination_id": "gate-zzz"})
                )
            )
        return completion_message(
            {
                "role": "assistant",
                "content": (
                    "That destination is not on the demo map, so no "
                    "navigation action was prepared."
                ),
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Take me to gate zzz")
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert payload["actions"] == []
    tool_result = json.loads(requests[1]["messages"][-1]["content"])
    assert tool_result["accepted"] is False


def test_live_chat_ignores_unvalidated_action_coordinates(monkeypatch) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return completion_message(
                tool_call_message(
                    (
                        "start_navigation",
                        {
                            "destination_id": "gate-a1",
                            "coordinates": [{"x": 0, "z": 0}],
                        },
                    )
                )
            )
        return completion_message(
            {
                "role": "assistant",
                "content": "The navigation request is ready for validation.",
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Where is Gate A1?")
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert payload["actions"] == [
        {"type": "START_NAVIGATION", "destinationId": "gate-a1"}
    ]
    assert validate_contract("action", payload["actions"][0]) == []


def test_live_chat_missing_credentials_returns_structured_503(
    monkeypatch,
) -> None:
    monkeypatch.delenv("AEROLENS_LLM_API_KEY", raising=False)
    monkeypatch.delenv("PERUN_API_KEY", raising=False)
    monkeypatch.setattr(main_module, "MODE", "live")

    response = post_chat("Where is Gate A1?")

    assert_structured_error(response, 503)
    lowered = response.text.lower()
    for forbidden in (
        "aerolens_llm_api_key",
        "perun_api_key",
        "api_key",
        "authorization",
    ):
        assert forbidden not in lowered


def test_live_chat_timeout_returns_structured_504(monkeypatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("upstream timed out")

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Where is Gate A1?")
    finally:
        http_client.close()

    assert_structured_error(response, 504)


@pytest.mark.parametrize(
    ("upstream_status", "expected_status"),
    [(500, 502), (429, 503)],
)
def test_live_chat_upstream_errors_return_structured_errors(
    monkeypatch,
    upstream_status: int,
    expected_status: int,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            upstream_status,
            json={"error": "upstream failure"},
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Where is Gate A1?")
    finally:
        http_client.close()

    assert_structured_error(response, expected_status)


@pytest.mark.parametrize(
    "make_response",
    [
        lambda: httpx.Response(200, content=b"not-json"),
        lambda: httpx.Response(200, json={"choices": []}),
    ],
    ids=["invalid-json", "no-choices"],
)
def test_live_chat_malformed_upstream_fails_safely(
    monkeypatch,
    make_response,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return make_response()

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Where is Gate A1?")
    finally:
        http_client.close()

    assert_structured_error(response, 502)


def test_live_public_responses_do_not_expose_api_key(monkeypatch) -> None:
    calls = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["count"] += 1
        if calls["count"] == 1:
            return completion_message(
                {
                    "role": "assistant",
                    "content": (
                        "Gate A1 is ready for client-side validation."
                    ),
                }
            )
        return httpx.Response(500, json={"error": "upstream failure"})

    http_client = enable_live(monkeypatch, handler)
    try:
        responses = [
            client.get("/api/v1/health"),
            post_chat("Where is Gate A1?"),
            post_chat("Where is Gate A1?"),
        ]
    finally:
        http_client.close()

    assert responses[0].json()["mode"] == "live"
    assert responses[1].status_code == 200
    assert responses[2].status_code == 502
    for response in responses:
        lowered = response.text.lower()
        assert TEST_API_KEY not in response.text
        assert "sk-" not in lowered
        assert "authorization" not in lowered
        assert "api_key" not in lowered
        assert "apikey" not in lowered
