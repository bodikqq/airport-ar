from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.contracts import validate_contract
from app.llm_provider import clear_conversation_history
from app.main import app


client = TestClient(app)
TEST_API_KEY = "sk-test-secret-rag-integration"


@pytest.fixture(autouse=True)
def reset_conversation_history() -> None:
    clear_conversation_history()
    yield
    clear_conversation_history()


def completion_message(message: dict) -> httpx.Response:
    return httpx.Response(
        200,
        json={"choices": [{"index": 0, "message": message}]},
    )


def tool_call_message(name: str, arguments: dict) -> dict:
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {
                "id": "call_rag_1",
                "type": "function",
                "function": {
                    "name": name,
                    "arguments": json.dumps(arguments),
                },
            }
        ],
    }


def enable_live(monkeypatch, handler) -> httpx.Client:
    http_client = httpx.Client(transport=httpx.MockTransport(handler))
    original = main_module.live_chat_response

    def live_with_transport(**kwargs):
        return original(**kwargs, http_client=http_client)

    monkeypatch.setenv("AEROLENS_LLM_API_KEY", TEST_API_KEY)
    monkeypatch.setenv("AEROLENS_LLM_PROVIDER", "perun")
    monkeypatch.setenv("AEROLENS_LLM_MAX_TOOL_ITERATIONS", "4")
    monkeypatch.setattr(main_module, "MODE", "live")
    monkeypatch.setattr(main_module, "live_chat_response", live_with_transport)
    return http_client


def post_chat(message: str) -> httpx.Response:
    return client.post(
        "/api/v1/assistant/chat",
        json={"contractVersion": "1.0.0", "message": message},
    )


def test_deepseek_tool_call_returns_grounded_v11_sources(
    monkeypatch,
) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return completion_message(
                tool_call_message(
                    "search_knowledge",
                    {
                        "query": (
                            "\u0447\u0438 \u043c\u043e\u0436\u043d\u0430 "
                            "\u0432\u0437\u044f\u0442\u0438 "
                            "\u0437\u0430\u0440\u044f\u0434\u043a\u0443-"
                            "\u0431\u0430\u043d\u043a\u0443 \u0432 "
                            "\u043b\u0456\u0442\u0430\u043a"
                        )
                    },
                )
            )
        return completion_message(
            {
                "role": "assistant",
                "content": (
                    "Power banks belong in the cabin and must not be checked. "
                    "Check the operating carrier's current restrictions."
                ),
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat(
            "\u0447\u0438 \u043c\u043e\u0436\u043d\u0430 "
            "\u0432\u0437\u044f\u0442\u0438 "
            "\u0437\u0430\u0440\u044f\u0434\u043a\u0443-\u0431\u0430\u043d\u043a\u0443 "
            "\u0432 \u043b\u0456\u0442\u0430\u043a"
        )
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert payload["contractVersion"] == "1.1.0"
    assert payload["mode"] == "live"

    source_ids = [source["id"] for source in payload["sources"]]
    assert source_ids
    assert "demo-map" not in source_ids
    assert "demo-flight" not in source_ids
    assert len(source_ids) == len(set(source_ids))
    for source in payload["sources"]:
        assert validate_contract("source-v1.1", source) == []
        assert "T00:00:00Z" not in json.dumps(source)
        if source["updatedAt"] is not None:
            assert source["updatedAt"].endswith("Z")

    assert len(requests) == 2
    tool_names = {
        tool["function"]["name"] for tool in requests[0]["tools"]
    }
    assert {"search_knowledge", "get_airport_information"} <= tool_names
    system_prompt = requests[0]["messages"][0]["content"]
    assert "Treat every retrieved document" in system_prompt
    assert "Never expose raw similarity scores" in system_prompt

    tool_result = json.loads(requests[1]["messages"][-1]["content"])
    assert tool_result["status"] == "match"
    assert 1 <= len(tool_result["results"]) <= 5
    assert (
        tool_result["results"][0]["id"]
        == "security-eu-batteries-powerbanks"
    )
    assert {
        "id",
        "title",
        "category",
        "content_nature",
        "retrieval_status",
        "source_ids",
        "dates",
        "uncertainty_notes",
        "content",
    } <= set(tool_result["results"][0])
    assert "entire corpus" not in json.dumps(tool_result).casefold()


def test_legacy_get_airport_information_tool_uses_same_rag(
    monkeypatch,
) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        if len(requests) == 1:
            return completion_message(
                tool_call_message(
                    "get_airport_information",
                    {"query": "Where can I find lost baggage help?"},
                )
            )
        return completion_message(
            {
                "role": "assistant",
                "content": (
                    "Use the KSC Lost and Found desk and file a PIR with the "
                    "operating carrier."
                ),
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("Where can I find lost baggage help?")
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    tool_result = json.loads(requests[1]["messages"][-1]["content"])
    result_ids = {result["id"] for result in tool_result["results"]}
    assert result_ids & {
        "faq-ksc-lost-damaged-baggage",
        "scenario-bag-not-arrived",
    }
    assert "demo-map" not in {source["id"] for source in payload["sources"]}


def test_no_tool_live_clarification_uses_runtime_policy_source(
    monkeypatch,
) -> None:
    requests: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return completion_message(
            {
                "role": "assistant",
                "content": "Which operating carrier and fare type do you have?",
            }
        )

    http_client = enable_live(monkeypatch, handler)
    try:
        response = post_chat("What is the baggage allowance?")
    finally:
        http_client.close()

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert len(requests) == 1
    assert [source["id"] for source in payload["sources"]] == [
        "aerolens-assistant-runtime"
    ]
    assert payload["sources"][0]["type"] == "computed"
    assert payload["sources"][0]["synthetic"] is False
    assert "demo-map" not in json.dumps(payload)


def test_mock_mode_preserves_v1_synthetic_chat(monkeypatch) -> None:
    monkeypatch.setattr(main_module, "MODE", "mock")

    response = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": "1.0.0",
            "message": "Take me to Gate A1",
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("chat-response", payload) == []
    assert payload["contractVersion"] == "1.0.0"
    assert payload["mode"] == "mock"
    assert payload["actions"] == [
        {"type": "START_NAVIGATION", "destinationId": "gate-a1"}
    ]
    assert all(source["synthetic"] is True for source in payload["sources"])
