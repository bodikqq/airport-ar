from __future__ import annotations

import copy
import json
from pathlib import Path

from app.contracts import (
    CHAT_RESPONSE_CONTRACT_VERSION,
    validate_calibrated_position_contract,
    validate_contract,
    validate_map_contract,
    validate_pose_contract,
    validate_route_contract,
)


ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "shared" / "fixtures" / "v1"
FIXTURES_V11 = ROOT / "shared" / "fixtures" / "v1.1"


def fixture(name: str) -> dict:
    with (FIXTURES / name).open(encoding="utf-8") as fixture_file:
        return json.load(fixture_file)


def fixture_v11(name: str) -> dict:
    with (FIXTURES_V11 / name).open(encoding="utf-8") as fixture_file:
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
    assert (
        validate_contract(
            "source-whitelist",
            fixture_v11("source-whitelist.json"),
        )
        == []
    )
    assert (
        validate_contract(
            "live-flight-board",
            fixture_v11("live-flight-board.json"),
        )
        == []
    )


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


def source_v11() -> dict:
    return {
        "id": "ryanair-cutoff",
        "type": "official",
        "label": "Ryanair check-in and bag-drop cut-off",
        "url": "https://example.test/ryanair-cutoff",
        "synthetic": False,
        "retrievedAt": None,
        "updatedAt": None,
        "checkedDate": "2026-11-29",
        "publishedDate": "2026-11-10",
        "retrievalStatus": "partial",
        "notes": "Calendar dates remain calendar dates.",
    }


def test_source_v11_accepts_nullable_timestamps_and_calendar_dates() -> None:
    source = source_v11()
    assert validate_contract("source-v1.1", source) == []
    assert validate_contract("source-v1.1", {**source, "retrievedAt": "2026-11-29T10:11:12Z"}) == []

    synthetic = {
        **source,
        "id": "synthetic-v11-source",
        "type": "synthetic",
        "synthetic": True,
        "retrievedAt": None,
        "updatedAt": None,
    }
    synthetic.pop("checkedDate")
    synthetic.pop("publishedDate")
    assert validate_contract("source-v1.1", synthetic) == []


def test_source_v11_rejects_missing_provenance_and_fabricated_dates() -> None:
    no_provenance = source_v11()
    no_provenance["checkedDate"] = None
    no_provenance["publishedDate"] = None
    assert_rejected(
        validate_contract("source-v1.1", no_provenance),
        "ANYOF",
    )

    date_only_updated = source_v11()
    date_only_updated["updatedAt"] = "2026-11-29"
    assert_rejected(validate_contract("source-v1.1", date_only_updated))

    invalid_checked_date = source_v11()
    invalid_checked_date["checkedDate"] = "29/11/2026"
    assert_rejected(validate_contract("source-v1.1", invalid_checked_date))

    missing_url = source_v11()
    missing_url.pop("url")
    assert_rejected(validate_contract("source-v1.1", missing_url), "REQUIRED")

    contradictory = source_v11()
    contradictory["synthetic"] = True
    assert_rejected(validate_contract("source-v1.1", contradictory), "CONST")

    invalid_status = source_v11()
    invalid_status["retrievalStatus"] = "complete"
    assert_rejected(validate_contract("source-v1.1", invalid_status))

    long_notes = source_v11()
    long_notes["notes"] = "x" * 501
    assert_rejected(validate_contract("source-v1.1", long_notes), "MAXLENGTH")


def test_source_v11_accepts_live_nature_and_provider() -> None:
    source = source_v11()
    source["dataNature"] = "live"
    source["provider"] = "Example provider"
    assert validate_contract("source-v1.1", source) == []

    source["dataNature"] = "realtime"
    assert_rejected(validate_contract("source-v1.1", source))


def test_source_whitelist_counts_and_public_fields() -> None:
    payload = fixture_v11("source-whitelist.json")
    assert validate_contract("source-whitelist", payload) == []

    invalid_status = copy.deepcopy(payload)
    invalid_status["sources"][0]["retrievalStatus"] = "complete"
    assert_rejected(validate_contract("source-whitelist", invalid_status))

    leaked_path = copy.deepcopy(payload)
    leaked_path["sources"][0]["archive_path"] = "docs/research/private.pdf"
    assert_rejected(validate_contract("source-whitelist", leaked_path))


def test_live_flight_board_requires_nullable_optional_fields_and_live_source() -> None:
    payload = fixture_v11("live-flight-board.json")
    assert validate_contract("live-flight-board", payload) == []

    missing_gate = copy.deepcopy(payload)
    missing_gate["flights"][0].pop("gate")
    assert_rejected(validate_contract("live-flight-board", missing_gate))

    static_source = copy.deepcopy(payload)
    static_source["source"]["dataNature"] = "static"
    assert_rejected(validate_contract("live-flight-board", static_source))

    v1_shape = copy.deepcopy(payload)
    v1_shape["flights"][0]["gateDestinationId"] = "gate-a1"
    assert_rejected(validate_contract("live-flight-board", v1_shape))


def test_chat_response_v11_dispatches_independently_from_v1() -> None:
    response = {
        "id": "chat-live-rag",
        "contractVersion": CHAT_RESPONSE_CONTRACT_VERSION,
        "mode": "live",
        "message": "Check the operating carrier before applying a bag limit.",
        "actions": [],
        "sources": [source_v11()],
        "createdAt": "2026-11-29T10:11:12Z",
    }
    assert validate_contract("chat-response", response) == []

    invalid = copy.deepcopy(response)
    invalid["sources"][0]["updatedAt"] = "2026-11-29"
    assert_rejected(validate_contract("chat-response", invalid))

    wrong_version = copy.deepcopy(response)
    wrong_version["contractVersion"] = "1.0.0"
    assert_rejected(validate_contract("chat-response", wrong_version))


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
    pharmacy = next(
        node for node in colocated["nodes"] if node["id"] == "pharmacy-node"
    )
    main = next(
        node for node in colocated["nodes"] if node["id"] == "main-junction"
    )
    pharmacy["x"] = main["x"]
    pharmacy["z"] = main["z"]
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
