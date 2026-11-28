from __future__ import annotations

import copy
import json
from pathlib import Path

from app.contracts import (
    validate_calibrated_position_contract,
    validate_contract,
    validate_map_contract,
    validate_pose_contract,
    validate_route_contract,
)


ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "shared" / "fixtures" / "v1"


def fixture(name: str) -> dict:
    with (FIXTURES / name).open(encoding="utf-8") as fixture_file:
        return json.load(fixture_file)


def assert_rejected(issues: list, code: str | None = None) -> None:
    assert issues
    if code is not None:
        assert any(issue.code == code for issue in issues)


def test_all_representative_fixtures_validate() -> None:
    assert validate_map_contract(fixture("demo-map.json")) == []
    assert validate_route_contract(fixture("demo-route.json")) == []
    assert validate_pose_contract(fixture("demo-pose.json")) == []
    assert (
        validate_calibrated_position_contract(
            fixture("demo-calibrated-position.json")
        )
        == []
    )
    assert validate_contract("chat-response", fixture("demo-chat-response.json")) == []
    assert (
        validate_contract(
            "destination-lookup",
            fixture("demo-destination-lookup.json"),
        )
        == []
    )
    assert validate_contract("flight-info", fixture("demo-flight.json")) == []


def test_health_contract_accepts_mock_and_live_modes() -> None:
    health = {
        "contractVersion": "1.0.0",
        "status": "ok",
        "service": "aerolens-api",
    }
    assert validate_contract("health", {**health, "mode": "mock"}) == []
    assert validate_contract("health", {**health, "mode": "live"}) == []
    assert_rejected(validate_contract("health", {**health, "mode": "other"}))


def test_action_contract_rejects_invalid_shapes() -> None:
    assert_rejected(
        validate_contract(
            "action",
            {"type": "SET_COORDINATES", "x": 1, "z": 2},
        )
    )
    assert_rejected(validate_contract("action", {"type": "START_NAVIGATION"}))
    assert_rejected(
        validate_contract(
            "action",
            {
                "type": "START_NAVIGATION",
                "destinationId": "gate-a1",
                "coordinates": [{"x": 1, "z": 2}],
            },
        ),
    )


def test_source_provenance_rules_reject_contradictions() -> None:
    source = copy.deepcopy(fixture("demo-map.json")["sources"][0])
    official = {
        **source,
        "id": "src-official-guide",
        "type": "official",
        "synthetic": False,
        "url": "https://example.test/airport-guide",
    }
    assert validate_contract("source", official) == []

    missing_url = {**official}
    missing_url.pop("url")
    assert_rejected(validate_contract("source", missing_url), "REQUIRED")

    official_marked_synthetic = {**official, "synthetic": True}
    assert_rejected(
        validate_contract("source", official_marked_synthetic),
        "CONST",
    )

    synthetic_marked_official = {
        **source,
        "synthetic": False,
    }
    assert_rejected(
        validate_contract("source", synthetic_marked_official),
        "CONST",
    )


def test_chat_request_accepts_calibrated_map_position() -> None:
    request = {
        "contractVersion": "1.0.0",
        "message": "Take me to Gate A1",
        "calibratedPosition": fixture("demo-calibrated-position.json"),
    }
    assert validate_contract("chat-request", request) == []

    invalid = copy.deepcopy(request)
    invalid["calibratedPosition"]["calibratedAt"] = "not-a-timestamp"
    assert_rejected(validate_contract("chat-request", invalid))


def test_chat_request_rejects_claimed_validity_without_tracked_state() -> None:
    for tracking_state in ("limited", "lost", "uninitialized"):
        request = {
            "contractVersion": "1.0.0",
            "message": "Take me to Gate A1",
            "calibratedPosition": fixture("demo-calibrated-position.json"),
        }
        request["calibratedPosition"]["validity"] = {
            "valid": True,
            "trackingState": tracking_state,
            "reasons": [],
        }
        assert_rejected(validate_contract("chat-request", request))

    valid_false = {
        "contractVersion": "1.0.0",
        "message": "Take me to Gate A1",
        "calibratedPosition": fixture("demo-calibrated-position.json"),
    }
    valid_false["calibratedPosition"]["validity"] = {
        "valid": False,
        "trackingState": "limited",
        "reasons": ["Tracking is limited."],
    }
    assert validate_contract("chat-request", valid_false) == []


def test_map_semantics_reject_duplicate_ids() -> None:
    candidate = copy.deepcopy(fixture("demo-map.json"))
    candidate["nodes"].append(copy.deepcopy(candidate["nodes"][0]))
    assert_rejected(validate_map_contract(candidate), "DUPLICATE_ID")


def test_map_semantics_reject_dangling_references() -> None:
    candidate = copy.deepcopy(fixture("demo-map.json"))
    candidate["edges"][0]["to"] = "missing-node"
    candidate["destinations"][0]["nodeId"] = "missing-destination-node"
    issues = validate_map_contract(candidate)
    assert_rejected(issues, "DANGLING_EDGE_REFERENCE")
    assert_rejected(issues, "DANGLING_DESTINATION_REFERENCE")


def test_map_semantics_reject_non_finite_coordinates() -> None:
    candidate = copy.deepcopy(fixture("demo-map.json"))
    candidate["nodes"][0]["x"] = float("nan")
    assert_rejected(validate_map_contract(candidate), "NON_FINITE_COORDINATE")


def test_map_semantics_reject_missing_provenance() -> None:
    candidate = copy.deepcopy(fixture("demo-map.json"))
    candidate["sources"] = []
    assert_rejected(validate_map_contract(candidate))


def test_map_semantics_reject_zero_edge_length() -> None:
    candidate = copy.deepcopy(fixture("demo-map.json"))
    candidate["edges"][0]["lengthMeters"] = 0
    assert_rejected(validate_map_contract(candidate), "EXCLUSIVEMINIMUM")


def test_map_semantics_reject_disconnection() -> None:
    candidate = copy.deepcopy(fixture("demo-map.json"))
    candidate["edges"][0]["closed"] = True
    assert_rejected(validate_map_contract(candidate), "DISCONNECTED_GRAPH")


def test_map_semantics_reject_colocated_and_mismatched_edges() -> None:
    colocated = copy.deepcopy(fixture("demo-map.json"))
    colocated["nodes"][4]["x"] = colocated["nodes"][1]["x"]
    colocated["nodes"][4]["z"] = colocated["nodes"][1]["z"]
    assert_rejected(
        validate_map_contract(colocated),
        "ZERO_LENGTH_GEOMETRY",
    )

    mismatched = copy.deepcopy(fixture("demo-map.json"))
    mismatched["edges"][3]["lengthMeters"] += 1
    assert_rejected(
        validate_map_contract(mismatched),
        "EDGE_LENGTH_MISMATCH",
    )


def test_pose_and_calibration_reject_invalid_validity() -> None:
    pose = copy.deepcopy(fixture("demo-pose.json"))
    pose["orientation"]["w"] = 0
    assert_rejected(validate_pose_contract(pose), "INVALID_QUATERNION")

    calibrated = copy.deepcopy(fixture("demo-calibrated-position.json"))
    calibrated["validity"]["trackingState"] = "limited"
    assert_rejected(validate_calibrated_position_contract(calibrated))
