from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any


BACKEND_DIR = Path(__file__).resolve().parents[1]
ROOT_DIR = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.rag_index import (  # noqa: E402
    DEFAULT_CORPUS_DIR,
    EXCLUDED_TRANSIT_IDS,
    TRANSIT_PREFIXES,
    get_default_knowledge_index,
)


EVALUATION_CASES = (
    DEFAULT_CORPUS_DIR / "evaluation-cases.json"
)
EXCLUDED_P3_CASE_IDS = frozenset({"parking-week"})
EXCLUDED_P3_QUESTION_MARKERS = (
    "\u20ac25",
    "\u20ac175",
    "day_to_price",
)


def _is_transit_case(required_rag_ids: list[str]) -> bool:
    return any(
        rag_id in EXCLUDED_TRANSIT_IDS
        or rag_id.startswith(TRANSIT_PREFIXES)
        for rag_id in required_rag_ids
    )


def _exclusion_reason(case: dict[str, Any]) -> str | None:
    required_rag_ids = [
        str(rag_id) for rag_id in case.get("required_rag_ids", [])
    ]
    if _is_transit_case(required_rag_ids):
        return (
            "excluded_outside_mvp: DPMK fares or bus-to-station transit "
            "are outside the MVP active-search scope."
        )
    question = str(case.get("question", ""))
    if case.get("id") in EXCLUDED_P3_CASE_IDS or any(
        marker in question for marker in EXCLUDED_P3_QUESTION_MARKERS
    ):
        return (
            "excluded_outside_mvp: disputed or unconfirmed P3 price detail "
            "is intentionally excluded from active search."
        )
    return None


def _first_relevant_rank(
    result_ids: list[str],
    required_ids: set[str],
) -> int | None:
    for rank, result_id in enumerate(result_ids, start=1):
        if result_id in required_ids:
            return rank
    return None


def evaluate() -> dict[str, Any]:
    evaluation = json.loads(EVALUATION_CASES.read_text(encoding="utf-8"))
    index = get_default_knowledge_index()
    cases: list[dict[str, Any]] = []
    reciprocal_ranks: list[float] = []
    hit_at_1 = 0
    hit_at_3 = 0
    hit_at_5 = 0
    excluded = 0
    no_match = 0

    for case in evaluation["cases"]:
        required_ids = {
            str(rag_id) for rag_id in case.get("required_rag_ids", [])
        }
        exclusion_reason = _exclusion_reason(case)
        if exclusion_reason is not None:
            excluded += 1
            cases.append(
                {
                    "id": case["id"],
                    "status": "excluded_outside_mvp",
                    "reason": exclusion_reason,
                    "required_rag_ids": sorted(required_ids),
                    "retrieved_rag_ids": [],
                    "rank": None,
                }
            )
            continue

        outcome = index.search_knowledge(
            query=str(case["question"]),
            as_of_date=case.get("as_of"),
        )
        result_ids = [hit.chunk.origin_fragment_id for hit in outcome.hits]
        rank = _first_relevant_rank(result_ids, required_ids)
        if outcome.status == "no_match":
            no_match += 1
        if rank is not None:
            reciprocal_ranks.append(1.0 / rank)
            if rank <= 1:
                hit_at_1 += 1
            if rank <= 3:
                hit_at_3 += 1
            if rank <= 5:
                hit_at_5 += 1
        cases.append(
            {
                "id": case["id"],
                "status": "hit" if rank is not None else "miss",
                "expected_behavior": case.get("expected_behavior"),
                "required_rag_ids": sorted(required_ids),
                "retrieved_rag_ids": result_ids,
                "rank": rank,
                "needs_clarification": outcome.needs_clarification,
            }
        )

    evaluated = len(cases) - excluded
    denominator = max(1, evaluated)
    metrics = {
        "evaluated_cases": evaluated,
        "excluded_cases": excluded,
        "hit_at_1": round(hit_at_1 / denominator, 4),
        "hit_at_3": round(hit_at_3 / denominator, 4),
        "hit_at_5": round(hit_at_5 / denominator, 4),
        "mrr": round(sum(reciprocal_ranks) / denominator, 4),
        "no_match_cases": no_match,
    }
    return {
        "schema": "aerolens-rag-evaluation-result-1.0",
        "evaluation_file": str(EVALUATION_CASES),
        "metrics": metrics,
        "cases": cases,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Evaluate the active KSC RAG index.",
    )
    parser.add_argument(
        "--compact",
        action="store_true",
        help="Print compact JSON instead of indented JSON.",
    )
    args = parser.parse_args()
    result = evaluate()
    print(
        json.dumps(
            result,
            ensure_ascii=False,
            indent=None if args.compact else 2,
        )
    )
    return 0 if result["metrics"]["hit_at_5"] >= 0.75 else 1


if __name__ == "__main__":
    raise SystemExit(main())
