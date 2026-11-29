from __future__ import annotations

from dataclasses import dataclass
import json
import math
from pathlib import Path
from typing import Any, Iterable

from jsonschema import Draft202012Validator
from referencing import Registry, Resource


CONTRACT_VERSION = "1.0.0"
CHAT_RESPONSE_CONTRACT_VERSION = "1.1.0"
SUPPORTED_CONTRACT_VERSIONS = frozenset(
    {CONTRACT_VERSION, CHAT_RESPONSE_CONTRACT_VERSION}
)
EDGE_LENGTH_TOLERANCE_METERS = 0.05
SCHEMA_ROOT = Path(__file__).resolve().parents[2] / "shared" / "schemas"
SCHEMA_DIR = SCHEMA_ROOT / "v1"
SCHEMA_V11_DIR = SCHEMA_ROOT / "v1.1"


@dataclass(frozen=True)
class ContractIssue:
    path: str
    code: str
    message: str

    def as_dict(self) -> dict[str, str]:
        return {
            "path": self.path,
            "code": self.code,
            "message": self.message,
        }


class ContractValidationError(ValueError):
    def __init__(self, contract_name: str, issues: Iterable[ContractIssue]):
        self.contract_name = contract_name
        self.issues = tuple(issues)
        detail = self.issues[0].message if self.issues else "unknown validation error"
        super().__init__(f"{contract_name} failed contract validation: {detail}")


def _load_schemas() -> tuple[dict[str, dict[str, Any]], Registry]:
    schemas: dict[str, dict[str, Any]] = {}
    resources: list[tuple[str, Resource[Any]]] = []

    for path in sorted(SCHEMA_DIR.glob("*.schema.json")):
        with path.open(encoding="utf-8") as schema_file:
            schema = json.load(schema_file)
        schema_id = schema["$id"]
        schemas[path.name] = schema
        resources.append((schema_id, Resource.from_contents(schema)))

    for path in sorted(SCHEMA_V11_DIR.glob("*.schema.json")):
        with path.open(encoding="utf-8") as schema_file:
            schema = json.load(schema_file)
        schema_id = schema["$id"]
        key = path.name.replace(".schema.json", "-v1.1.schema.json")
        schemas[key] = schema
        resources.append((schema_id, Resource.from_contents(schema)))

    return schemas, Registry().with_resources(resources)


_SCHEMAS, _REGISTRY = _load_schemas()
_VALIDATORS = {
    name: Draft202012Validator(schema, registry=_REGISTRY)
    for name, schema in _SCHEMAS.items()
}


def _schema_name(name: str) -> str:
    return name if name.endswith(".schema.json") else f"{name}.schema.json"


def _resolve_contract_name(name: str, payload: Any) -> str:
    if name in {
        "source-whitelist",
        "live-flight-board",
        "user-document",
        "user-document-request",
    }:
        return f"{name}-v1.1"
    if (
        name == "chat-response"
        and isinstance(payload, dict)
        and payload.get("contractVersion") == CHAT_RESPONSE_CONTRACT_VERSION
    ):
        return "chat-response-v1.1"
    return name


def _json_path(parts: Iterable[str | int]) -> str:
    path = "$"
    for part in parts:
        if isinstance(part, int):
            path += f"[{part}]"
        else:
            path += f".{part}"
    return path


def validate_contract(name: str, payload: Any) -> list[ContractIssue]:
    resolved_name = _resolve_contract_name(name, payload)
    validator = _VALIDATORS[_schema_name(resolved_name)]
    issues = [
        ContractIssue(
            path=_json_path(error.absolute_path),
            code=error.validator.upper(),
            message=error.message,
        )
        for error in sorted(
            validator.iter_errors(payload),
            key=lambda error: tuple(
                str(part) for part in error.absolute_path
            ),
        )
    ]
    issues.extend(_non_finite_number_issues(payload))
    return issues


def require_valid_contract(name: str, payload: Any) -> None:
    issues = validate_contract(name, payload)
    if issues:
        raise ContractValidationError(name, issues)


def _finite_number(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _non_finite_number_issues(
    value: Any,
    path: str = "$",
) -> list[ContractIssue]:
    if isinstance(value, float) and not math.isfinite(value):
        return [
            ContractIssue(
                path=path,
                code="NON_FINITE_NUMBER",
                message="Numeric contract values must be finite JSON numbers.",
            )
        ]
    if isinstance(value, dict):
        issues: list[ContractIssue] = []
        for key, child in value.items():
            issues.extend(
                _non_finite_number_issues(child, f"{path}.{key}")
            )
        return issues
    if isinstance(value, list):
        issues = []
        for index, child in enumerate(value):
            issues.extend(
                _non_finite_number_issues(child, f"{path}[{index}]")
            )
        return issues
    return []


def _duplicate_issues(
    values: list[dict[str, Any]],
    path: str,
    label: str,
) -> list[ContractIssue]:
    issues: list[ContractIssue] = []
    seen: set[str] = set()
    for index, value in enumerate(values):
        identifier = value["id"]
        if identifier in seen:
            issues.append(
                ContractIssue(
                    path=f"{path}[{index}].id",
                    code="DUPLICATE_ID",
                    message=f'Duplicate {label} ID "{identifier}".',
                )
            )
        seen.add(identifier)
    return issues


def validate_map_contract(payload: Any) -> list[ContractIssue]:
    schema_issues = validate_contract("map", payload)
    if any(issue.code != "NON_FINITE_NUMBER" for issue in schema_issues):
        return schema_issues

    assert isinstance(payload, dict)
    nodes = payload["nodes"]
    edges = payload["edges"]
    destinations = payload["destinations"]
    sources = payload["sources"]
    issues: list[ContractIssue] = list(schema_issues)

    node_ids = {node["id"] for node in nodes}
    issues.extend(_duplicate_issues(nodes, "$.nodes", "node"))
    issues.extend(_duplicate_issues(edges, "$.edges", "edge"))
    issues.extend(
        _duplicate_issues(destinations, "$.destinations", "destination")
    )
    issues.extend(_duplicate_issues(sources, "$.sources", "source"))

    for index, node in enumerate(nodes):
        if not _finite_number(node["x"]) or not _finite_number(node["z"]):
            issues.append(
                ContractIssue(
                    path=f"$.nodes[{index}]",
                    code="NON_FINITE_COORDINATE",
                    message=(
                        f'Node "{node["id"]}" must have finite x/z coordinates.'
                    ),
                )
            )

    nodes_by_id = {node["id"]: node for node in nodes}
    adjacency: dict[str, set[str]] = {node_id: set() for node_id in node_ids}
    for index, edge in enumerate(edges):
        length = edge["lengthMeters"]
        if not _finite_number(length) or length <= 0:
            issues.append(
                ContractIssue(
                    path=f"$.edges[{index}].lengthMeters",
                    code="INVALID_EDGE_LENGTH",
                    message=(
                        f'Edge "{edge["id"]}" must have a finite length '
                        "greater than zero."
                    ),
                )
            )
        if edge["from"] == edge["to"]:
            issues.append(
                ContractIssue(
                    path=f"$.edges[{index}]",
                    code="SELF_LOOP",
                    message=(
                        f'Edge "{edge["id"]}" must connect two different nodes.'
                    ),
                )
            )
        for endpoint in ("from", "to"):
            if edge[endpoint] not in node_ids:
                issues.append(
                    ContractIssue(
                        path=f"$.edges[{index}].{endpoint}",
                        code="DANGLING_EDGE_REFERENCE",
                        message=(
                            f'Edge "{edge["id"]}" references unknown node '
                            f'"{edge[endpoint]}".'
                        ),
                    )
                )
        endpoints_known = edge["from"] in node_ids and edge["to"] in node_ids
        if endpoints_known and edge["from"] != edge["to"]:
            start = nodes_by_id[edge["from"]]
            end = nodes_by_id[edge["to"]]
            if (
                _finite_number(start["x"])
                and _finite_number(start["z"])
                and _finite_number(end["x"])
                and _finite_number(end["z"])
            ):
                geometric_length = math.hypot(
                    end["x"] - start["x"],
                    end["z"] - start["z"],
                )
                if geometric_length <= EDGE_LENGTH_TOLERANCE_METERS:
                    issues.append(
                        ContractIssue(
                            path=f"$.edges[{index}]",
                            code="ZERO_LENGTH_GEOMETRY",
                            message=(
                                f'Edge "{edge["id"]}" connects distinct nodes '
                                "at effectively the same x/z position."
                            ),
                        )
                    )
                elif (
                    _finite_number(length)
                    and abs(length - geometric_length)
                    > EDGE_LENGTH_TOLERANCE_METERS
                ):
                    issues.append(
                        ContractIssue(
                            path=f"$.edges[{index}].lengthMeters",
                            code="EDGE_LENGTH_MISMATCH",
                            message=(
                                f'Edge "{edge["id"]}" lengthMeters must match '
                                "the endpoint distance within "
                                f"{EDGE_LENGTH_TOLERANCE_METERS:g} m."
                            ),
                        )
                    )
        if endpoints_known and edge.get("closed") is not True:
            adjacency[edge["from"]].add(edge["to"])
            adjacency[edge["to"]].add(edge["from"])

    for index, destination in enumerate(destinations):
        if destination["nodeId"] not in node_ids:
            issues.append(
                ContractIssue(
                    path=f"$.destinations[{index}].nodeId",
                    code="DANGLING_DESTINATION_REFERENCE",
                    message=(
                        f'Destination "{destination["id"]}" references unknown '
                        f'node "{destination["nodeId"]}".'
                    ),
                )
            )

    if nodes:
        # This is intentionally weak connectivity over open edges. Directed
        # reachability is deferred to issue #6.
        visited: set[str] = set()
        queue = [nodes[0]["id"]]
        while queue:
            current = queue.pop()
            if current in visited:
                continue
            visited.add(current)
            queue.extend(adjacency[current] - visited)
        if len(visited) != len(nodes):
            unreachable = sorted(node_ids - visited)
            issues.append(
                ContractIssue(
                    path="$.edges",
                    code="DISCONNECTED_GRAPH",
                    message=(
                        "Open graph edges do not connect every node. "
                        f'Unreachable: {", ".join(unreachable)}.'
                    ),
                )
            )

    aliases: dict[str, str] = {}
    for destination_index, destination in enumerate(destinations):
        for alias_index, alias in enumerate(destination["aliases"]):
            normalized = alias.strip().casefold()
            owner = aliases.get(normalized)
            if owner is not None and owner != destination["id"]:
                issues.append(
                    ContractIssue(
                        path=(
                            f"$.destinations[{destination_index}]"
                            f".aliases[{alias_index}]"
                        ),
                        code="AMBIGUOUS_ALIAS",
                        message=(
                            f'Alias "{alias}" is shared by destinations '
                            f'"{owner}" and "{destination["id"]}".'
                        ),
                    )
                )
            aliases[normalized] = destination["id"]

    return issues


def validate_pose_contract(payload: Any) -> list[ContractIssue]:
    schema_issues = validate_contract("pose", payload)
    if schema_issues:
        return schema_issues

    position = payload["position"]
    orientation = payload["orientation"]
    values = [
        position["x"],
        position["y"],
        position["z"],
        orientation["x"],
        orientation["y"],
        orientation["z"],
        orientation["w"],
    ]
    issues: list[ContractIssue] = []
    if not all(_finite_number(value) for value in values):
        issues.append(
            ContractIssue(
                path="$",
                code="NON_FINITE_POSE",
                message="Pose position and orientation values must be finite.",
            )
        )

    quaternion_length = math.hypot(*(orientation[axis] for axis in "xyzw"))
    if abs(quaternion_length - 1) > 0.01:
        issues.append(
            ContractIssue(
                path="$.orientation",
                code="INVALID_QUATERNION",
                message="Pose orientation must be a normalized quaternion.",
            )
        )
    return issues


def validate_calibrated_position_contract(payload: Any) -> list[ContractIssue]:
    schema_issues = validate_contract("calibrated-position", payload)
    if schema_issues:
        return schema_issues

    issues: list[ContractIssue] = []
    position = payload["mapPosition"]
    if not _finite_number(position["x"]) or not _finite_number(position["z"]):
        issues.append(
            ContractIssue(
                path="$.mapPosition",
                code="NON_FINITE_COORDINATE",
                message=(
                    "Calibrated map position must contain finite x/z coordinates."
                ),
            )
        )
    validity = payload["validity"]
    if validity["valid"] and validity["trackingState"] != "tracked":
        issues.append(
            ContractIssue(
                path="$.validity",
                code="INVALID_POSE_VALIDITY",
                message="A valid map position requires tracked pose state.",
            )
        )
    return issues


def validate_route_contract(payload: Any) -> list[ContractIssue]:
    schema_issues = validate_contract("route", payload)
    if schema_issues:
        return schema_issues

    issues: list[ContractIssue] = []
    for index, point in enumerate(payload["points"]):
        if not _finite_number(point["x"]) or not _finite_number(point["z"]):
            issues.append(
                ContractIssue(
                    path=f"$.points[{index}]",
                    code="NON_FINITE_COORDINATE",
                    message=(
                        "Route points must contain finite x/z coordinates."
                    ),
                )
            )
    return issues
