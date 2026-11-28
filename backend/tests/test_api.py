from __future__ import annotations

import copy
import json
from pathlib import Path
import re

from fastapi.testclient import TestClient

from app.contracts import CONTRACT_VERSION, validate_contract
from app.main import app


client = TestClient(app)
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


def test_mock_chat_resolves_gate_and_validates_contract() -> None:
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
    assert payload["actions"] == [
        {
            "type": "START_NAVIGATION",
            "destinationId": "gate-a1",
        }
    ]
    assert "no route has started" in payload["message"]
    assert all("coordinates" not in action for action in payload["actions"])


def test_mock_chat_resolves_seeded_flight_gate_and_stop() -> None:
    gate = client.post(
        "/api/v1/assistant/chat",
        json={
            "contractVersion": CONTRACT_VERSION,
            "message": "Where is my gate?",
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
            "message": "Where is my gate?",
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
            "message": "Where is my gate?",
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
