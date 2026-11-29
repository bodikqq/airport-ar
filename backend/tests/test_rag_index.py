from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil

import numpy as np
import pytest

from app.rag_index import (
    DEFAULT_CORPUS_DIR,
    FastEmbedMultilingualE5Small,
    KnowledgeBaseIndex,
    load_corpus_chunks,
    source_metadata_for_ids,
)


CORPUS_FILES = (
    "rag-corpus.json",
    "sources-registry.json",
    "places.json",
)


class CountingEmbedder:
    model_name = "test/multilingual-fixture"
    dimension = 16

    def __init__(
        self,
        model_version: str = "test-v1",
        prep_settings: dict | None = None,
    ) -> None:
        self.model_version = model_version
        self.prep_settings = prep_settings or {
            "document_prefix": "passage: ",
            "query_prefix": "query: ",
        }
        self.document_calls = 0
        self.query_calls = 0

    @staticmethod
    def _vector(text: str) -> np.ndarray:
        digest = hashlib.sha256(text.encode("utf-8")).digest()
        values = np.frombuffer(digest[:16], dtype=np.uint8).astype(np.float32)
        return values - 127.5

    def embed_documents(self, texts) -> np.ndarray:
        self.document_calls += 1
        return np.vstack([self._vector(text) for text in texts])

    def embed_query(self, text: str) -> np.ndarray:
        self.query_calls += 1
        return self._vector(text)


def copy_corpus(target: Path) -> Path:
    target.mkdir(parents=True)
    for name in CORPUS_FILES:
        shutil.copy2(DEFAULT_CORPUS_DIR / name, target / name)
    return target


def test_index_build_and_disk_reuse_without_embedding(
    tmp_path: Path,
) -> None:
    first_embedder = CountingEmbedder()
    index = KnowledgeBaseIndex.load_or_build(
        index_dir=tmp_path / "index",
        embedder=first_embedder,
    )

    assert index.embeddings.dtype == np.float32
    assert index.embeddings.shape == (len(index.chunks), 16)
    assert first_embedder.document_calls == 1
    assert index.index_path.is_file()
    assert index.metadata_path.is_file()

    metadata = json.loads(index.metadata_path.read_text(encoding="utf-8"))
    assert metadata["model_name"] == first_embedder.model_name
    assert metadata["model_version"] == first_embedder.model_version
    assert metadata["dimension"] == first_embedder.dimension
    assert metadata["prep_settings"] == first_embedder.prep_settings
    assert metadata["corpus_hash"]

    cached_embedder = CountingEmbedder()
    reloaded = KnowledgeBaseIndex.load_or_build(
        index_dir=index.index_dir,
        embedder=cached_embedder,
    )
    assert reloaded.chunks
    assert cached_embedder.document_calls == 0
    assert cached_embedder.query_calls == 0


def test_index_rebuilds_when_corpus_hash_changes(tmp_path: Path) -> None:
    corpus_dir = copy_corpus(tmp_path / "corpus")
    index_dir = tmp_path / "index"
    first_embedder = CountingEmbedder()
    KnowledgeBaseIndex.load_or_build(
        corpus_dir=corpus_dir,
        index_dir=index_dir,
        embedder=first_embedder,
    )
    assert first_embedder.document_calls == 1

    corpus = json.loads(
        (corpus_dir / "rag-corpus.json").read_text(encoding="utf-8")
    )
    corpus["research_date"] = "2026-11-30"
    (corpus_dir / "rag-corpus.json").write_text(
        json.dumps(corpus, ensure_ascii=False),
        encoding="utf-8",
    )

    changed_embedder = CountingEmbedder()
    KnowledgeBaseIndex.load_or_build(
        corpus_dir=corpus_dir,
        index_dir=index_dir,
        embedder=changed_embedder,
    )
    assert changed_embedder.document_calls == 1


def test_index_rebuilds_when_model_or_prep_settings_change(
    tmp_path: Path,
) -> None:
    index_dir = tmp_path / "index"
    first_embedder = CountingEmbedder()
    KnowledgeBaseIndex.load_or_build(
        index_dir=index_dir,
        embedder=first_embedder,
    )
    assert first_embedder.document_calls == 1

    changed_model = CountingEmbedder(model_version="test-v2")
    KnowledgeBaseIndex.load_or_build(
        index_dir=index_dir,
        embedder=changed_model,
    )
    assert changed_model.document_calls == 1

    changed_prep = CountingEmbedder(
        model_version="test-v2",
        prep_settings={
            "document_prefix": "passage: ",
            "query_prefix": "query: ",
            "revision": "2",
        },
    )
    KnowledgeBaseIndex.load_or_build(
        index_dir=index_dir,
        embedder=changed_prep,
    )
    assert changed_prep.document_calls == 1


def test_default_corpus_excludes_transit_and_disputed_pricing() -> None:
    chunks = load_corpus_chunks()
    active_ids = {chunk.origin_fragment_id for chunk in chunks}
    assert not any(
        fragment_id.startswith("ksc-transport-bus23-")
        or fragment_id.startswith("ksc-transport-dpmk-fares-")
        for fragment_id in active_ids
    )
    assert "scenario-bus-to-station" not in active_ids

    for chunk in chunks:
        assert len(chunk.text) <= 1400
        searchable = "\n".join(
            [
                chunk.title,
                chunk.text,
                *chunk.keywords,
                *chunk.places_aliases,
            ]
        ).casefold()
        assert "\u20ac25/day" not in searchable
        assert "\u20ac175" not in searchable
        assert "day_to_price" not in searchable
        assert "franti\u0161k\u00e1nska 1" not in searchable

    inclusive_chunks = load_corpus_chunks(include_transit=True)
    inclusive_ids = {chunk.origin_fragment_id for chunk in inclusive_chunks}
    assert "scenario-bus-to-station" in inclusive_ids
    assert any(
        fragment_id.startswith("ksc-transport-dpmk-fares-")
        for fragment_id in inclusive_ids
    )


def test_fragment_without_approved_source_is_not_indexed(
    tmp_path: Path,
) -> None:
    corpus_dir = copy_corpus(tmp_path / "corpus")
    corpus_path = corpus_dir / "rag-corpus.json"
    corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
    corpus["fragments"].append(
        {
            "id": "test-unapproved-source",
            "title": "Unapproved source fragment",
            "content": "This content must never enter the retrieval index.",
            "category": "faq",
            "language": "en",
            "source_ids": ["wizz-bags-candidate"],
            "content_nature": "structured_official_source",
            "retrieval_status": "повний текст",
        }
    )
    corpus_path.write_text(
        json.dumps(corpus, ensure_ascii=False),
        encoding="utf-8",
    )

    chunks = load_corpus_chunks(corpus_dir)
    indexed_ids = {chunk.origin_fragment_id for chunk in chunks}

    assert chunks
    assert "test-unapproved-source" not in indexed_ids


@pytest.fixture(scope="module")
def real_index() -> KnowledgeBaseIndex:
    return KnowledgeBaseIndex.load_or_build(
        embedder=FastEmbedMultilingualE5Small()
    )


@pytest.mark.parametrize(
    ("query", "expected_ids"),
    [
        (
            "\u0447\u0438 \u043c\u043e\u0436\u043d\u0430 "
            "\u0432\u0437\u044f\u0442\u0438 "
            "\u0437\u0430\u0440\u044f\u0434\u043a\u0443-\u0431\u0430\u043d\u043a\u0443 "
            "\u0432 \u043b\u0456\u0442\u0430\u043a",
            {"security-eu-batteries-powerbanks"},
        ),
        (
            "\u0434\u0435 \u0432\u0438\u043f\u0438\u0442\u0438 "
            "\u043a\u0430\u0432\u0438 \u0434\u043e "
            "\u043a\u043e\u043d\u0442\u0440\u043e\u043b\u044e",
            {"ksc-cafes-zones", "scenario-where-to-eat"},
        ),
        (
            "\u0432\u0430\u043b\u0456\u0437\u0430 \u043d\u0435 "
            "\u043f\u0440\u0438\u043b\u0435\u0442\u0456\u043b\u0430",
            {
                "scenario-bag-not-arrived",
                "faq-ksc-lost-damaged-baggage",
            },
        ),
        (
            "\u043f\u043e\u0442\u0440\u0456\u0431\u043d\u0430 "
            "\u0434\u043e\u043f\u043e\u043c\u043e\u0433\u0430 "
            "\u043b\u044e\u0434\u0438\u043d\u0456 \u043d\u0430 "
            "\u043a\u0440\u0456\u0441\u043b\u0456 "
            "\u043a\u043e\u043b\u0456\u0441\u043d\u043e\u043c\u0443",
            {
                "prm-eu-1107-booking-and-late-request",
                "scenario-need-assistance",
                "prm-mobility-crutches-wheelchairs-dogs",
            },
        ),
        ("kde zaparkujem na P1", {"ksc-parking-p1-p2-p3"}),
        (
            "what is the Ryanair bag drop cutoff",
            {"airline-ryanair-checkin-boarding-deadlines"},
        ),
    ],
)
def test_real_multilingual_retrieval(
    real_index: KnowledgeBaseIndex,
    query: str,
    expected_ids: set[str],
) -> None:
    result = real_index.search_knowledge(query)
    assert result.status == "match"
    assert expected_ids & {
        hit.chunk.origin_fragment_id for hit in result.hits
    }


def test_irrelevant_query_returns_no_match(
    real_index: KnowledgeBaseIndex,
) -> None:
    result = real_index.search_knowledge("recipe for Ukrainian borscht")
    assert result.status == "no_match"
    assert result.hits == []


def test_carrier_fare_date_filters_and_general_rules(
    real_index: KnowledgeBaseIndex,
) -> None:
    ryanair = real_index.search_knowledge(
        "bag drop cutoff",
        carrier="Ryanair",
    )
    assert ryanair.status == "match"
    for hit in ryanair.hits:
        if hit.chunk.category != "airline_rules":
            continue
        assert "Ryanair" in str(hit.chunk.applicability.get("carrier"))

    basic_fare = real_index.search_knowledge(
        "checked baggage allowance",
        carrier="Ryanair",
        fare="Basic",
    )
    airline_hits = [
        hit
        for hit in basic_fare.hits
        if hit.chunk.category == "airline_rules"
    ]
    assert airline_hits
    assert all(
        "Ryanair" in str(hit.chunk.applicability.get("carrier"))
        for hit in airline_hits
    )

    rights = real_index.search_knowledge(
        "EU261 compensation for a delayed flight",
        carrier="Ryanair",
    )
    assert any(
        hit.chunk.origin_fragment_id.startswith("rights-eu261-")
        for hit in rights.hits
    )

    before_rule = real_index.search_knowledge(
        "Ryanair 60 minute bag drop cutoff",
        as_of_date="2026-11-01",
    )
    assert "airline-ryanair-checkin-boarding-deadlines" not in {
        hit.chunk.origin_fragment_id for hit in before_rule.hits
    }
    after_rule = real_index.search_knowledge(
        "Ryanair 60 minute bag drop cutoff",
        as_of_date="2026-11-29",
    )
    assert "airline-ryanair-checkin-boarding-deadlines" in {
        hit.chunk.origin_fragment_id for hit in after_rule.hits
    }


def test_ambiguous_carrier_rules_require_clarification(
    real_index: KnowledgeBaseIndex,
) -> None:
    result = real_index.search_knowledge("what is the baggage allowance")
    assert result.status == "match"
    assert result.needs_clarification is True
    assert result.clarification_reason


def test_source_metadata_never_pads_calendar_dates() -> None:
    metadata = source_metadata_for_ids(["eu-citizen"])
    assert metadata
    source = metadata[0]
    assert source["retrievedAt"] == "2026-11-29T00:18:57Z"
    assert source["updatedAt"] is None
    published_date = source.get("publishedDate")
    assert published_date is None or "T" not in published_date
    assert "T00:00:00Z" not in json.dumps(source)
