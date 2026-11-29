from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

from fastapi.testclient import TestClient

import app.main as main_module
from app.contracts import validate_contract
from app.main import app
from app.rag_index import DEFAULT_CORPUS_DIR


client = TestClient(app)


def registry() -> dict:
    path = DEFAULT_CORPUS_DIR / "sources-registry.json"
    return json.loads(path.read_text(encoding="utf-8"))


def normalize_status(value: str) -> str:
    return {
        "повний текст": "full",
        "частковий": "partial",
        "недоступний": "unavailable",
    }.get(" ".join(value.split()).casefold(), "unavailable")


def test_whitelist_returns_only_approved_sources_and_matching_counts() -> None:
    response = client.get("/api/v1/sources/whitelist")

    assert response.status_code == 200
    payload = response.json()
    assert validate_contract("source-whitelist", payload) == []

    raw = registry()["sources"]
    approved = {
        source["id"]
        for source in raw
        if source.get("approved_for_facts") is True
    }
    returned = {source["id"] for source in payload["sources"]}
    assert returned == approved
    assert "wizz-bags-candidate" not in returned

    assert payload["counts"]["totalInRegistry"] == len(raw)
    assert payload["counts"]["approved"] == len(approved)
    assert payload["counts"]["excluded"] == len(raw) - len(approved)
    status_counts = Counter(
        normalize_status(source.get("retrieval_status", ""))
        for source in raw
    )
    assert payload["counts"]["retrievalStatus"] == {
        "full": status_counts["full"],
        "partial": status_counts["partial"],
        "unavailable": status_counts["unavailable"],
    }


def test_whitelist_maps_checked_dates_and_never_leaks_paths() -> None:
    response = client.get("/api/v1/sources/whitelist")
    payload = response.json()
    by_id = {source["id"]: source for source in payload["sources"]}
    raw_by_id = {source["id"]: source for source in registry()["sources"]}

    retrieved_source = by_id["dpmk-line23"]
    assert retrieved_source["checkedDate"] == raw_by_id["dpmk-line23"]["retrieved_at"]
    assert retrieved_source["archived"] is True

    checked_source = by_id["airport-home"]
    assert checked_source["checkedDate"] == raw_by_id["airport-home"]["prior_checked_on"]
    assert checked_source["archived"] is False

    serialized = response.text
    assert "archive_path" not in serialized
    assert "docs/research" not in serialized
    assert "docs\\research" not in serialized


def test_whitelist_is_available_in_live_mode_without_network(
    monkeypatch,
) -> None:
    monkeypatch.setattr(main_module, "MODE", "live")

    response = client.get("/api/v1/sources/whitelist")

    assert response.status_code == 200
    assert validate_contract("source-whitelist", response.json()) == []


def test_whitelist_live_provider_group_is_explicitly_disabled() -> None:
    response = client.get("/api/v1/sources/whitelist")
    payload = response.json()

    assert len(payload["liveProviders"]) == 1
    provider = payload["liveProviders"][0]
    assert provider["enabled"] is False
    assert provider["lastSuccessfulFetchAt"] is None
    assert "disabled" in provider["freeTierNote"].lower()
