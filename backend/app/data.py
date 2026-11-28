from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .contracts import (
    ContractValidationError,
    validate_map_contract,
    validate_route_contract,
)


ROOT_DIR = Path(__file__).resolve().parents[2]
FIXTURE_DIR = ROOT_DIR / "shared" / "fixtures" / "v1"


def _load_json(name: str) -> Any:
    with (FIXTURE_DIR / name).open(encoding="utf-8") as fixture_file:
        return json.load(fixture_file)


DEMO_MAP = _load_json("demo-map.json")
DEMO_ROUTE = _load_json("demo-route.json")
DEMO_FLIGHT = _load_json("demo-flight.json")
DEMO_AIRPORT_INFO = _load_json("demo-airport-info.json")

_map_issues = validate_map_contract(DEMO_MAP)
if _map_issues:
    raise ContractValidationError("map", _map_issues)

_route_issues = validate_route_contract(DEMO_ROUTE)
if _route_issues:
    raise ContractValidationError("route", _route_issues)

DESTINATIONS_BY_ID = {
    destination["id"]: destination for destination in DEMO_MAP["destinations"]
}

DEMO_FLIGHT_RESPONSE = {
    "contractVersion": "1.0.0",
    "synthetic": True,
    "flight": DEMO_FLIGHT["flight"],
    "sources": DEMO_FLIGHT["sources"],
    "generatedAt": DEMO_FLIGHT["generatedAt"],
}


def map_source() -> dict[str, Any]:
    return DEMO_MAP["sources"][0]


def flight_source() -> dict[str, Any]:
    return DEMO_FLIGHT["sources"][0]


def airport_guidance_source() -> dict[str, Any]:
    return DEMO_AIRPORT_INFO["sources"][0]
