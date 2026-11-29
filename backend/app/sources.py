from __future__ import annotations

from collections import Counter
from datetime import UTC, datetime
import json
from pathlib import Path
from typing import Any

from .flights import get_flight_service
from .rag_index import (
    DEFAULT_CORPUS_DIR,
    MAX_USER_DOCUMENT_CHARS,
    MAX_USER_DOCUMENTS,
    list_user_documents,
    load_source_registry,
    user_documents_enabled,
)


RETRIEVAL_STATUS_BY_LABEL = {
    "повний текст": "full",
    "частковий": "partial",
    "недоступний": "unavailable",
}


def _now_utc() -> str:
    return (
        datetime.now(UTC)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def _normalize_retrieval_status(value: Any) -> str:
    normalized = " ".join(str(value or "").split()).casefold()
    return RETRIEVAL_STATUS_BY_LABEL.get(normalized, "unavailable")


def _checked_date(source: dict[str, Any]) -> str | None:
    for key in ("retrieved_at", "prior_checked_on"):
        value = source.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _approved_source(source: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": source["id"],
        "publisher": source["publisher"],
        "title": source["title"],
        "url": source["url"],
        "language": source["language"],
        "sourceType": source["source_type"],
        "retrievalStatus": _normalize_retrieval_status(
            source.get("retrieval_status")
        ),
        "checkedDate": _checked_date(source),
        "archived": isinstance(source.get("archive_path"), str),
    }


def build_source_whitelist(
    corpus_dir: Path = DEFAULT_CORPUS_DIR,
) -> dict[str, Any]:
    approved_by_id = load_source_registry(corpus_dir)
    with (corpus_dir / "sources-registry.json").open(
        encoding="utf-8"
    ) as registry_file:
        registry = json.load(registry_file)
    raw_sources = registry.get("sources", [])
    if not isinstance(raw_sources, list):
        raise ValueError("sources-registry.json must contain a sources array.")

    approved_sources = [
        _approved_source(source)
        for source in raw_sources
        if isinstance(source, dict)
        and source.get("id") in approved_by_id
    ]
    status_counts = Counter(
        _normalize_retrieval_status(source.get("retrieval_status"))
        for source in raw_sources
        if isinstance(source, dict)
    )
    total = len([source for source in raw_sources if isinstance(source, dict)])
    approved = len(approved_sources)

    return {
        "contractVersion": "1.1.0",
        "generatedAt": _now_utc(),
        "counts": {
            "totalInRegistry": total,
            "approved": approved,
            "excluded": total - approved,
            "retrievalStatus": {
                "full": status_counts["full"],
                "partial": status_counts["partial"],
                "unavailable": status_counts["unavailable"],
            },
        },
        "sources": approved_sources,
        "liveProviders": [get_flight_service().provider_descriptor()],
        "userDocuments": {
            "enabled": user_documents_enabled(),
            "maxDocuments": MAX_USER_DOCUMENTS,
            "maxChars": MAX_USER_DOCUMENT_CHARS,
        },
        "userAddedDocuments": [
            document.summary() for document in list_user_documents()
        ],
    }
