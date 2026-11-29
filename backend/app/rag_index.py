from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import date, datetime, UTC
import hashlib
import json
import math
import os
from pathlib import Path
import re
import threading
import unicodedata
from typing import Any, Literal, Protocol, Sequence
from urllib.parse import urlparse
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import numpy as np


ROOT_DIR = Path(__file__).resolve().parents[2]
DEFAULT_CORPUS_DIR = ROOT_DIR / "docs" / "research" / "kosice-airport"
DEFAULT_INDEX_DIR = ROOT_DIR / "backend" / "data"

MODEL_NAME = "intfloat/multilingual-e5-small"
MODEL_VERSION = "fastembed-0.9.1:onnx/model.onnx:v1"
MODEL_DIMENSION = 384
MODEL_MAX_LENGTH = 512
DOCUMENT_PREFIX = "passage: "
QUERY_PREFIX = "query: "
INDEX_FORMAT_VERSION = "1"
DEFAULT_TOP_K = 5
MAX_CHUNK_CHARACTERS = 1400
MAX_USER_DOCUMENTS = 20
MAX_USER_DOCUMENT_CHARS = 300_000
MAX_USER_TITLE_CHARS = 160
DEFAULT_USER_SOURCES_DIR = DEFAULT_INDEX_DIR / "user_sources"
USER_DOC_ID_PATTERN = re.compile(r"^user-[a-z0-9][a-z0-9-]{7,55}$")
USER_CONTROL_CHARS_PATTERN = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

TOKEN_PATTERN = re.compile(r"[^\W_]+", re.UNICODE)
DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")
UTC_TIMESTAMP_PATTERN = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$"
)
COMBINING_MARKS_PATTERN = re.compile(r"[\u0300-\u036f]")

TRANSIT_PREFIXES = (
    "ksc-transport-bus23-",
    "ksc-transport-dpmk-fares-",
)
EXCLUDED_TRANSIT_IDS = frozenset({"scenario-bus-to-station"})
DISPUTED_P3_MARKERS = (
    "\u20ac25/day",
    "\u20ac175",
    "day_to_price",
)
BENZE_COMPARISON_MARKERS = (
    "Franti\u0161k\u00e1nska 1",
    "Frantiskanska 1",
)

CARRIER_ALIASES: dict[str, tuple[str, ...]] = {
    "ryanair": ("ryanair",),
    "wizz_air": ("wizz air", "wizz"),
    "austrian": ("austrian", "austrian airlines"),
    "swiss": ("swiss", "swiss international"),
    "lot": ("lot", "lot polish"),
    "smartwings": ("smartwings",),
}

DEPENDENT_RULE_TRIGGERS = (
    "baggage",
    "bag limit",
    "bag drop",
    "hand luggage",
    "carry-on",
    "carry on",
    "counter",
    "check-in",
    "check in",
    "gate cutoff",
    "gate cut-off",
    "online check-in fee",
    "online check in fee",
    "children",
    "infant",
    "pets",
    "pet ",
    "dog",
    "\u0431\u0430\u0433\u0430\u0436",
    "\u0440\u0443\u0447\u043d\u0430 \u043f\u043e\u043a\u043b\u0430\u0434\u0430",
    "\u0440\u0435\u0454\u0441\u0442\u0440\u0430\u0446\u0456\u044f",
    "\u0433\u0435\u0439\u0442",
    "\u0434\u0456\u0442\u0438",
    "\u0442\u0432\u0430\u0440\u0438\u043d\u0438",
)

ZONE_ALIASES = {
    "landside": (
        "landside",
        "before security",
        "public terminal",
        "\u0434\u043e \u043a\u043e\u043d\u0442\u0440\u043e\u043b\u044e",
    ),
    "airside": (
        "airside",
        "after security",
        "\u043f\u0456\u0441\u043b\u044f \u043a\u043e\u043d\u0442\u0440\u043e\u043b\u044e",
        "\u0437\u0430 \u043a\u043e\u043d\u0442\u0440\u043e\u043b\u0435\u043c",
    ),
    "airside_non_schengen": (
        "non-schengen",
        "non schengen",
        "outside schengen",
        "\u043f\u043e\u0437\u0430 \u0448\u0435\u043d\u0433\u0435\u043d",
    ),
}

EXACT_PHRASES = (
    "F\u00e9nix",
    "BENZE",
    "Runway 01-19",
    "Taxiway Alfa",
    "Business Lounge",
    "Ryanair",
    "Wizz Air",
    "Austrian",
    "SWISS",
    "LOT",
    "Smartwings",
    "PIR",
    "1519 SDR",
    "143/1998",
    "P1",
    "P2",
    "P3",
)

LEXICAL_STOP_WORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "at",
        "be",
        "can",
        "do",
        "does",
        "for",
        "how",
        "i",
        "in",
        "is",
        "of",
        "on",
        "or",
        "the",
        "to",
        "what",
        "where",
        "with",
        "kde",
        "je",
        "na",
        "do",
        "v",
        "vo",
        "sa",
        "pre",
        "z",
        "zo",
        "\u0447\u0438",
        "\u043c\u043e\u0436\u043d\u0430",
        "\u0432\u0437\u044f\u0442\u0438",
        "\u0432",
        "\u0443",
        "\u043d\u0430",
        "\u0434\u043e",
        "\u0456",
        "\u0439",
        "\u0442\u0430",
        "\u0449\u043e",
        "\u044f\u043a",
        "\u0434\u0435",
        "\u043c\u0435\u043d\u0456",
        "\u044f",
        "\u0437",
        "\u0437\u0430",
        "\u0434\u043b\u044f",
        "\u0446\u0435",
        "\u0454",
    }
)


class EmbeddingBackend(Protocol):
    model_name: str
    model_version: str
    dimension: int
    prep_settings: dict[str, Any]

    def embed_documents(self, texts: Sequence[str]) -> np.ndarray:
        ...

    def embed_query(self, text: str) -> np.ndarray:
        ...


_FASTEMBED_REGISTRATION_LOCK = threading.Lock()


def _ensure_fastembed_model_registered() -> None:
    from fastembed import TextEmbedding
    from fastembed.common.model_description import ModelSource, PoolingType

    supported = TextEmbedding.list_supported_models()
    if any(
        str(model.get("model", "")).casefold() == MODEL_NAME.casefold()
        for model in supported
    ):
        return

    with _FASTEMBED_REGISTRATION_LOCK:
        supported = TextEmbedding.list_supported_models()
        if any(
            str(model.get("model", "")).casefold() == MODEL_NAME.casefold()
            for model in supported
        ):
            return
        TextEmbedding.add_custom_model(
            model=MODEL_NAME,
            pooling=PoolingType.MEAN,
            normalization=True,
            sources=ModelSource(hf=MODEL_NAME),
            dim=MODEL_DIMENSION,
            model_file="onnx/model.onnx",
            description=(
                "Multilingual E5 small text embeddings, 512 input tokens."
            ),
            license="MIT",
        )


class FastEmbedMultilingualE5Small:
    model_name = MODEL_NAME
    model_version = MODEL_VERSION
    dimension = MODEL_DIMENSION
    prep_settings = {
        "document_prefix": DOCUMENT_PREFIX,
        "query_prefix": QUERY_PREFIX,
        "max_length": MODEL_MAX_LENGTH,
        "pooling": "MEAN",
        "normalization": True,
        "output_dtype": "float32",
    }

    def __init__(self, cache_dir: str | None = None) -> None:
        os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
        self.cache_dir = cache_dir or os.getenv(
            "AEROLENS_EMBEDDING_CACHE_DIR"
        )
        self._embedder: Any | None = None

    def _get_embedder(self) -> Any:
        if self._embedder is None:
            _ensure_fastembed_model_registered()
            from fastembed import TextEmbedding

            kwargs: dict[str, Any] = {}
            if self.cache_dir:
                kwargs["cache_dir"] = self.cache_dir
            self._embedder = TextEmbedding(model_name=MODEL_NAME, **kwargs)
        return self._embedder

    @staticmethod
    def _normalize(vectors: np.ndarray) -> np.ndarray:
        matrix = np.asarray(vectors, dtype=np.float32)
        if matrix.ndim == 1:
            matrix = matrix.reshape(1, -1)
        norms = np.linalg.norm(matrix, axis=1, keepdims=True)
        norms = np.where(norms == 0, 1.0, norms)
        return (matrix / norms).astype(np.float32, copy=False)

    def embed_documents(self, texts: Sequence[str]) -> np.ndarray:
        prefixed = [f"{DOCUMENT_PREFIX}{text}" for text in texts]
        vectors = list(self._get_embedder().embed(prefixed, batch_size=32))
        return self._normalize(np.vstack(vectors))

    def embed_query(self, text: str) -> np.ndarray:
        vectors = list(
            self._get_embedder().embed(
                [f"{QUERY_PREFIX}{text}"],
                batch_size=1,
            )
        )
        return self._normalize(np.vstack(vectors))[0]


@dataclass(frozen=True)
class KnowledgeChunk:
    id: str
    origin_fragment_id: str
    title: str
    text: str
    category: str
    language: str
    applicability: dict[str, Any]
    source_ids: list[str]
    valid_from: str | None
    valid_until: str | None
    retrieval_status: Literal["full", "partial", "unavailable"]
    content_nature: str
    uncertainty_notes: str | None
    mvp_priority: bool
    keywords: list[str]
    places_aliases: list[str] = field(default_factory=list)
    dates: dict[str, str | None] = field(default_factory=dict)
    origin: Literal["curated", "user"] = "curated"
    user_document_id: str | None = None
    user_added_at: str | None = None
    verified: bool = True

    @classmethod
    def from_dict(cls, payload: dict[str, Any]) -> KnowledgeChunk:
        return cls(**payload)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)

    def indexable_text(self) -> str:
        aliases = " | ".join(self.places_aliases)
        keywords = " | ".join(self.keywords)
        return (
            f"{self.title}\nKeywords: {keywords}\n"
            f"Places: {aliases}\n{self.text}"
        ).strip()


@dataclass(frozen=True)
class UserDocument:
    id: str
    title: str
    publisher: str | None
    url: str | None
    language: str | None
    text: str
    added_at: str
    chunk_count: int

    def summary(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "publisher": self.publisher,
            "url": self.url,
            "language": self.language,
            "addedAt": self.added_at,
            "chunkCount": self.chunk_count,
            "verified": False,
        }

    def as_record(self) -> dict[str, Any]:
        return {
            **self.summary(),
            "text": self.text,
        }

    @classmethod
    def from_record(cls, payload: dict[str, Any]) -> UserDocument:
        identifier = payload.get("id")
        title = payload.get("title")
        text = payload.get("text")
        added_at = payload.get("addedAt")
        if (
            not isinstance(identifier, str)
            or USER_DOC_ID_PATTERN.fullmatch(identifier) is None
            or not isinstance(title, str)
            or not title.strip()
            or not isinstance(text, str)
            or not text.strip()
            or not isinstance(added_at, str)
            or not added_at.strip()
        ):
            raise ValueError("Invalid user document record.")
        publisher = payload.get("publisher")
        url = payload.get("url")
        language = payload.get("language")
        if publisher is not None and not isinstance(publisher, str):
            raise ValueError("Invalid user document publisher.")
        if url is not None and not isinstance(url, str):
            raise ValueError("Invalid user document URL.")
        if language is not None and not isinstance(language, str):
            raise ValueError("Invalid user document language.")
        chunks = _split_text(_sanitize_text(text), MAX_CHUNK_CHARACTERS)
        if not chunks:
            raise ValueError("User document has no indexable text.")
        return cls(
            id=identifier,
            title=title.strip()[:MAX_USER_TITLE_CHARS],
            publisher=(publisher or "").strip() or None,
            url=(url or "").strip() or None,
            language=(language or "").strip() or None,
            text=text,
            added_at=added_at.strip(),
            chunk_count=len(chunks),
        )


class UserDocumentError(ValueError):
    def __init__(self, field: str, message: str) -> None:
        self.field = field
        self.message = message
        super().__init__(message)


def user_documents_enabled() -> bool:
    return os.getenv("AEROLENS_ALLOW_USER_DOCS", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def user_sources_dir() -> Path:
    configured = os.getenv("AEROLENS_USER_SOURCES_DIR", "").strip()
    return Path(configured) if configured else DEFAULT_USER_SOURCES_DIR


def _validate_optional_string(
    value: Any,
    field: str,
    max_length: int,
) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise UserDocumentError(field, f"{field} must be a string.")
    stripped = value.strip()
    if not stripped:
        return None
    if len(stripped) > max_length:
        raise UserDocumentError(
            field,
            f"{field} must be at most {max_length} characters.",
        )
    if USER_CONTROL_CHARS_PATTERN.search(stripped):
        raise UserDocumentError(field, f"{field} contains control characters.")
    return stripped


def validate_user_document_payload(
    payload: dict[str, Any],
) -> dict[str, Any]:
    title = _validate_optional_string(
        payload.get("title"),
        "title",
        MAX_USER_TITLE_CHARS,
    )
    if title is None:
        raise UserDocumentError("title", "A title is required.")
    text = payload.get("text")
    if not isinstance(text, str) or not text.strip():
        raise UserDocumentError("text", "Document text is required.")
    if len(text) > MAX_USER_DOCUMENT_CHARS:
        raise UserDocumentError(
            "text",
            f"Document text must be at most {MAX_USER_DOCUMENT_CHARS} characters.",
        )
    if USER_CONTROL_CHARS_PATTERN.search(text):
        raise UserDocumentError(
            "text",
            "Document text contains binary or control characters.",
        )
    publisher = _validate_optional_string(payload.get("publisher"), "publisher", 160)
    language = _validate_optional_string(payload.get("language"), "language", 16)
    if language is not None and len(language) < 2:
        raise UserDocumentError(
            "language",
            "language must be at least 2 characters.",
        )
    url = _validate_optional_string(payload.get("url"), "url", 1000)
    if url is not None:
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise UserDocumentError("url", "URL must be an http(s) address.")
    sanitized = _sanitize_text(text)
    if not sanitized.strip():
        raise UserDocumentError("text", "Document text has no usable content.")
    if len(_split_text(sanitized, MAX_CHUNK_CHARACTERS)) == 0:
        raise UserDocumentError("text", "Document text has no usable content.")
    return {
        "title": title,
        "publisher": publisher,
        "url": url,
        "language": language,
        "text": text,
    }


_USER_STORE_LOCK = threading.Lock()


def _user_document_paths(directory: Path) -> list[Path]:
    if not directory.is_dir():
        return []
    return sorted(
        path
        for path in directory.glob("*.json")
        if path.is_file() and USER_DOC_ID_PATTERN.fullmatch(path.stem)
    )


def list_user_documents(directory: Path | None = None) -> list[UserDocument]:
    resolved = directory or user_sources_dir()
    documents: list[UserDocument] = []
    for path in _user_document_paths(resolved):
        try:
            payload = _load_json(path)
            if not isinstance(payload, dict):
                continue
            documents.append(UserDocument.from_record(payload))
        except (OSError, ValueError, TypeError):
            continue
    return sorted(documents, key=lambda document: (document.added_at, document.id))


def save_user_document(
    payload: dict[str, Any],
    directory: Path | None = None,
) -> UserDocument:
    resolved = directory or user_sources_dir()
    normalized = validate_user_document_payload(payload)
    with _USER_STORE_LOCK:
        documents = list_user_documents(resolved)
        if len(documents) >= MAX_USER_DOCUMENTS:
            raise UserDocumentError(
                "text",
                f"At most {MAX_USER_DOCUMENTS} user documents are allowed.",
            )
        identifier = f"user-{uuid4().hex[:12]}"
        added_at = (
            datetime.now(UTC)
            .replace(microsecond=0)
            .isoformat()
            .replace("+00:00", "Z")
        )
        chunks = _split_text(
            _sanitize_text(normalized["text"]),
            MAX_CHUNK_CHARACTERS,
        )
        document = UserDocument(
            id=identifier,
            title=normalized["title"],
            publisher=normalized["publisher"],
            url=normalized["url"],
            language=normalized["language"],
            text=normalized["text"],
            added_at=added_at,
            chunk_count=len(chunks),
        )
        resolved.mkdir(parents=True, exist_ok=True)
        target = resolved / f"{identifier}.json"
        temporary = resolved / f"{identifier}.json.tmp"
        temporary.write_text(
            json.dumps(document.as_record(), ensure_ascii=False, indent=2)
            + "\n",
            encoding="utf-8",
        )
        os.replace(temporary, target)
        return document


def remove_user_document(
    document_id: str,
    directory: Path | None = None,
) -> UserDocument:
    if USER_DOC_ID_PATTERN.fullmatch(document_id) is None:
        raise KeyError(document_id)
    resolved = directory or user_sources_dir()
    with _USER_STORE_LOCK:
        target = resolved / f"{document_id}.json"
        if not target.is_file():
            raise KeyError(document_id)
        payload = _load_json(target)
        if not isinstance(payload, dict):
            raise KeyError(document_id)
        document = UserDocument.from_record(payload)
        target.unlink()
        return document


def user_chunks_for_document(document: UserDocument) -> list[KnowledgeChunk]:
    parts = _split_text(_sanitize_text(document.text), MAX_CHUNK_CHARACTERS)
    chunks: list[KnowledgeChunk] = []
    for index, text_part in enumerate(parts, start=1):
        chunks.append(
            KnowledgeChunk(
                id=f"{document.id}#{index}",
                origin_fragment_id=document.id,
                title=document.title,
                text=text_part,
                category="user_document",
                language=document.language or "unknown",
                applicability={},
                source_ids=[document.id],
                valid_from=None,
                valid_until=None,
                retrieval_status="full",
                content_nature="user_provided",
                uncertainty_notes=(
                    "Added by the user in this session; not verified by the project."
                ),
                mvp_priority=False,
                keywords=[],
                places_aliases=[],
                dates={
                    "retrievedAt": None,
                    "updatedAt": None,
                    "publishedDate": None,
                    "validFrom": None,
                    "validUntil": None,
                },
                origin="user",
                user_document_id=document.id,
                user_added_at=document.added_at,
                verified=False,
            )
        )
    return chunks


def load_user_chunks(directory: Path | None = None) -> list[KnowledgeChunk]:
    return [
        chunk
        for document in list_user_documents(directory)
        for chunk in user_chunks_for_document(document)
    ]


def user_source_metadata(document_id: str) -> dict[str, Any] | None:
    document = next(
        (
            candidate
            for candidate in list_user_documents()
            if candidate.id == document_id
        ),
        None,
    )
    if document is None:
        return None
    item: dict[str, Any] = {
        "id": document.id,
        "type": "user_provided",
        "label": document.title,
        "synthetic": False,
        "retrievedAt": None,
        "updatedAt": None,
        "checkedDate": document.added_at[:10],
        "retrievalStatus": "full",
        "notes": (
            "Added by the user in this session; not verified by the project."
        ),
    }
    if document.url is not None:
        item["url"] = document.url
    return item


@dataclass(frozen=True)
class KnowledgeSearchHit:
    chunk: KnowledgeChunk
    semantic_score: float
    lexical_score: float
    exact_phrase_boost: float
    fused_score: float

    def tool_payload(self) -> dict[str, Any]:
        return {
            "id": self.chunk.origin_fragment_id,
            "title": self.chunk.title,
            "category": self.chunk.category,
            "content_nature": self.chunk.content_nature,
            "retrieval_status": self.chunk.retrieval_status,
            "source_ids": self.chunk.source_ids,
            "dates": self.chunk.dates,
            "uncertainty_notes": self.chunk.uncertainty_notes,
            "content": self.chunk.text,
            "origin": self.chunk.origin,
            "userProvided": self.chunk.origin == "user",
            "verified": self.chunk.verified,
            "addedAt": self.chunk.user_added_at,
        }


@dataclass(frozen=True)
class KnowledgeSearchOutcome:
    status: Literal["match", "no_match"]
    hits: list[KnowledgeSearchHit]
    needs_clarification: bool = False
    clarification_reason: str | None = None
    known_gaps: list[str] = field(default_factory=list)
    conflicts: list[str] = field(default_factory=list)

    @property
    def results(self) -> list[KnowledgeSearchHit]:
        return self.hits

    def tool_payload(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "results": [hit.tool_payload() for hit in self.hits],
            "needs_clarification": self.needs_clarification,
            "clarification_reason": self.clarification_reason,
            "known_gaps": self.known_gaps,
            "conflicts": self.conflicts,
        }


def _fold(text: str) -> str:
    normalized = unicodedata.normalize("NFKD", text.casefold())
    return COMBINING_MARKS_PATTERN.sub("", normalized)


def _lexical_text(text: str) -> str:
    return " ".join(TOKEN_PATTERN.findall(_fold(text)))


# Query expansion is a small EN/SK airport vocabulary, not a translation
# service or an answer lookup. Documents are still retrieved with real E5
# vectors, BM25 and metadata filters; no fragment IDs occur in these rules.
SEARCH_CONCEPTS = (
    (r"\b(coffee|cafes?|kav\w*|kaviarn\w*)\b", "coffee cafe"),
    (r"\b(crutch\w*|barl\w*)\b", "crutches mobility aids"),
    (r"\b(overbook\w*|denied boarding|odmiet\w* nastup\w*|nastup\w* odmiet\w*)\b", "denied boarding overbooking"),
    (r"\b(complain\w*|complaint\w*|staz\w*|reklamac\w*)\b", "complaint passenger rights enforcement"),
    (r"\b(power\s*bank\w*|powerbank\w*|lithium|litiov\w*|bateri\w*)\b", "power banks lithium batteries"),
    (r"\b(liquids?|tekutin\w*)\b", "liquids gels security"),
    (r"\b(medicin\w*|medication\w*|liek\w*)\b", "medicines medication"),
    (r"\b(lost baggage|missing baggage|lost luggage|straten\w* batozin\w*|batozin\w* nedoraz\w*)\b", "lost missing baggage PIR"),
    (r"\b(cancel\w*|zrus\w*)\b", "flight cancellation rerouting"),
    (r"\b(delay\w*|meskan\w*|meska\w*)\b", "flight delay passenger rights"),
)


def _query_concepts(query: str) -> list[str]:
    folded = _lexical_text(query)
    return [terms for pattern, terms in SEARCH_CONCEPTS if re.search(pattern, folded)]


def _expand_search_query(query: str) -> str:
    concepts = _query_concepts(query)
    return query if not concepts else query + "\nAirport search terms: " + "; ".join(concepts)


def _has_airport_context(query: str) -> bool:
    if _query_concepts(query):
        return True
    return bool(re.search(
        r"\b(airport|terminal|flight|boarding|gate|security|passport|visa|ees|"
        r"baggage|luggage|suitcase|bag|parking|lounge|pharmacy|wifi|wi fi|"
        r"toilet|restroom|assistance|wheelchair|eat|food|restaurant|"
        r"ryanair|wizz|austrian|swiss|lot|smartwings|kosice|ksc|pir|"
        r"letisk\w*|let\w*|odlet\w*|prilet\w*|batozin\w*|pas\w*|"
        r"kontrol\w*|bezpecnost\w*|lekaren\w*|pomoc\w*|voz\w*|"
        r"parkov\w*|salonik\w*|brana|jedlo|toalet\w*|"
        r"валіз\w*|багаж\w*|кави|павербанк\w*|літак\w*|"
        r"крісл\w*|милиц\w*)\b",
        _lexical_text(query),
    )) or any(_fold(name) in _fold(query) for name in EXACT_PHRASES)


def _topic_boost(chunk: KnowledgeChunk, concepts: Sequence[str]) -> float:
    # Prefer a rule explicitly about the requested subject over a broad
    # airline overview that happens to match the carrier name.
    title_tokens = set(_tokenize(chunk.title))
    keyword_tokens = set(_tokenize(" ".join(chunk.keywords)))
    boost = 0.0
    for concept in concepts:
        tokens = set(_tokenize(concept))
        if tokens & title_tokens:
            boost += 0.025
        elif tokens & keyword_tokens:
            boost += 0.012
    return boost


def _tokenize(text: str) -> list[str]:
    raw_tokens = TOKEN_PATTERN.findall(text.casefold())
    tokens: list[str] = []
    for token in raw_tokens:
        folded = _fold(token)
        if folded in LEXICAL_STOP_WORDS:
            continue
        tokens.append(folded)
        if folded != token:
            tokens.append(token)
    return tokens


def _documents_overlap(left: KnowledgeChunk, right: KnowledgeChunk) -> bool:
    left_title = _lexical_text(left.title)
    right_title = _lexical_text(right.title)
    if left_title and left_title == right_title:
        return True
    left_tokens = set(_tokenize(left.text))
    right_tokens = set(_tokenize(right.text))
    if not left_tokens or not right_tokens:
        return False
    return (
        len(left_tokens & right_tokens)
        / min(len(left_tokens), len(right_tokens))
        >= 0.82
    )


def _truncate(value: Any, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    return stripped[:limit] if stripped else None


def _calendar_date(value: Any) -> str | None:
    if not isinstance(value, str) or not DATE_PATTERN.fullmatch(value):
        return None
    try:
        date.fromisoformat(value)
    except ValueError:
        return None
    return value


def _utc_timestamp(value: Any) -> str | None:
    if not isinstance(value, str) or not UTC_TIMESTAMP_PATTERN.fullmatch(value):
        return None
    return value


def _normalise_retrieval_status(value: Any) -> Literal[
    "full", "partial", "unavailable"
]:
    folded = _fold(value if isinstance(value, str) else "")
    if "unavailable" in folded or "\u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f" in folded:
        return "unavailable"
    if "partial" in folded or "\u0447\u0430\u0441\u0442" in folded:
        return "partial"
    return "full"


def _sanitize_text(text: str) -> str:
    kept_lines: list[str] = []
    for line in text.splitlines():
        folded_line = _fold(line)
        if any(marker.casefold() in line.casefold() for marker in DISPUTED_P3_MARKERS):
            continue
        if any(
            _fold(marker) in folded_line for marker in BENZE_COMPARISON_MARKERS
        ):
            continue
        kept_lines.append(line)
    return "\n".join(kept_lines).strip()


def _is_excluded_transit(fragment_id: str) -> bool:
    return fragment_id in EXCLUDED_TRANSIT_IDS or fragment_id.startswith(
        TRANSIT_PREFIXES
    )


def _split_text(text: str, max_characters: int) -> list[str]:
    text = text.strip()
    if not text:
        return []
    if len(text) <= max_characters:
        return [text]

    chunks: list[str] = []
    current = ""
    for paragraph in re.split(r"\n{2,}", text):
        candidate = f"{current}\n\n{paragraph}".strip() if current else paragraph.strip()
        if len(candidate) <= max_characters:
            current = candidate
            continue
        if current:
            chunks.append(current)
            current = ""
        if len(paragraph) <= max_characters:
            current = paragraph.strip()
            continue
        sentences = re.split(r"(?<=[.!?])\s+", paragraph)
        for sentence in sentences:
            sentence = sentence.strip()
            if not sentence:
                continue
            candidate = f"{current} {sentence}".strip() if current else sentence
            if len(candidate) <= max_characters:
                current = candidate
                continue
            if current:
                chunks.append(current)
            while len(sentence) > max_characters:
                chunks.append(sentence[:max_characters].strip())
                sentence = sentence[max_characters:].strip()
            current = sentence
    if current:
        chunks.append(current)
    return chunks


def _load_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def compute_corpus_hash(corpus_dir: Path = DEFAULT_CORPUS_DIR) -> str:
    digest = hashlib.sha256()
    for name in (
        "rag-corpus.json",
        "sources-registry.json",
        "places.json",
    ):
        digest.update(name.encode("utf-8"))
        digest.update(b"\0")
        digest.update((corpus_dir / name).read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def load_source_registry(
    corpus_dir: Path = DEFAULT_CORPUS_DIR,
) -> dict[str, dict[str, Any]]:
    registry = _load_json(corpus_dir / "sources-registry.json")
    sources = registry.get("sources", [])
    if not isinstance(sources, list):
        raise ValueError("sources-registry.json must contain a sources array.")
    return {
        str(source["id"]): source
        for source in sources
        if isinstance(source, dict)
        and source.get("approved_for_facts") is True
        and isinstance(source.get("id"), str)
    }


def _place_aliases_by_rag_id(
    places_payload: dict[str, Any],
) -> dict[str, list[str]]:
    aliases_by_rag_id: dict[str, set[str]] = {}
    for place in places_payload.get("places", []):
        if not isinstance(place, dict):
            continue
        aliases: set[str] = set()
        for key in (
            "name",
            "name_sk",
            "name_uk",
            "aliases",
            "aliases_en",
            "aliases_sk",
            "aliases_uk",
        ):
            value = place.get(key)
            if isinstance(value, str):
                aliases.add(value)
            elif isinstance(value, list):
                aliases.update(
                    alias for alias in value if isinstance(alias, str)
                )
        rag_ids = place.get("rag_ids", [])
        if not isinstance(rag_ids, list):
            continue
        for rag_id in rag_ids:
            if isinstance(rag_id, str):
                aliases_by_rag_id.setdefault(rag_id, set()).update(aliases)
    return {
        rag_id: sorted(alias for alias in aliases if alias.strip())
        for rag_id, aliases in aliases_by_rag_id.items()
    }


def load_corpus_chunks(
    corpus_dir: Path = DEFAULT_CORPUS_DIR,
    include_transit: bool = False,
) -> list[KnowledgeChunk]:
    corpus = _load_json(corpus_dir / "rag-corpus.json")
    places = _load_json(corpus_dir / "places.json")
    approved_sources = load_source_registry(corpus_dir)
    aliases_by_rag_id = _place_aliases_by_rag_id(places)
    fragments = corpus.get("fragments", [])
    if not isinstance(fragments, list):
        raise ValueError("rag-corpus.json must contain a fragments array.")

    chunks: list[KnowledgeChunk] = []
    for fragment in fragments:
        if not isinstance(fragment, dict):
            continue
        fragment_id = str(fragment.get("id", ""))
        if not fragment_id:
            continue
        if not include_transit and _is_excluded_transit(fragment_id):
            continue

        raw_source_ids = fragment.get("source_ids", [])
        if not isinstance(raw_source_ids, list):
            raw_source_ids = []
        source_ids = [
            source_id
            for source_id in raw_source_ids
            if isinstance(source_id, str) and source_id in approved_sources
        ]
        if not source_ids and isinstance(fragment.get("source_id"), str):
            fallback_source_id = str(fragment["source_id"])
            if fallback_source_id in approved_sources:
                source_ids = [fallback_source_id]
        if not source_ids:
            continue

        title = _sanitize_text(str(fragment.get("title", fragment_id)))
        text = _sanitize_text(str(fragment.get("content", "")))
        if not text:
            continue

        keywords = [
            keyword
            for keyword in fragment.get("keywords", [])
            if isinstance(keyword, str)
            and _sanitize_text(keyword) == keyword.strip()
        ]
        places_aliases = [
            alias
            for alias in aliases_by_rag_id.get(fragment_id, [])
            if _sanitize_text(alias) == alias.strip()
        ]
        applicability = fragment.get("applicability", {})
        if not isinstance(applicability, dict):
            applicability = {}
        retrieval_status = _normalise_retrieval_status(
            fragment.get("retrieval_status")
        )
        uncertainty_notes = _truncate(fragment.get("uncertainty_notes"), 1000)
        valid_from = _calendar_date(fragment.get("valid_from"))
        valid_until = _calendar_date(fragment.get("valid_until"))
        dates = {
            "retrievedAt": _utc_timestamp(fragment.get("retrieved_at")),
            "updatedAt": _utc_timestamp(fragment.get("updated_at")),
            "publishedDate": _calendar_date(fragment.get("published_at")),
            "validFrom": valid_from,
            "validUntil": valid_until,
        }

        for index, text_part in enumerate(
            _split_text(text, MAX_CHUNK_CHARACTERS),
            start=1,
        ):
            chunk_id = fragment_id if index == 1 and "\n\n" not in text_part else (
                f"{fragment_id}#{index}"
            )
            chunks.append(
                KnowledgeChunk(
                    id=chunk_id,
                    origin_fragment_id=fragment_id,
                    title=title,
                    text=text_part,
                    category=str(fragment.get("category", "unknown")),
                    language=str(fragment.get("language", "unknown")),
                    applicability=applicability,
                    source_ids=source_ids,
                    valid_from=valid_from,
                    valid_until=valid_until,
                    retrieval_status=retrieval_status,
                    content_nature=str(
                        fragment.get("content_nature", "unknown")
                    ),
                    uncertainty_notes=uncertainty_notes,
                    mvp_priority=fragment.get("mvp_priority") is True,
                    keywords=keywords,
                    places_aliases=places_aliases,
                    dates=dates,
                )
            )
    return chunks


class _BM25Scorer:
    def __init__(self, chunks: Sequence[KnowledgeChunk]) -> None:
        self._term_frequencies: list[dict[str, float]] = []
        self._document_lengths: list[float] = []
        document_frequency: dict[str, int] = {}
        field_weights = {
            "title": 4.0,
            "keywords": 3.0,
            "places_aliases": 4.0,
            "text": 1.0,
        }

        for chunk in chunks:
            field_values = {
                "title": chunk.title,
                "keywords": " ".join(chunk.keywords),
                "places_aliases": " ".join(chunk.places_aliases),
                "text": chunk.text,
            }
            frequencies: dict[str, float] = {}
            for field_name, value in field_values.items():
                weight = field_weights[field_name]
                for token in _tokenize(value):
                    frequencies[token] = frequencies.get(token, 0.0) + weight
            self._term_frequencies.append(frequencies)
            self._document_lengths.append(sum(frequencies.values()))
            for token in frequencies:
                document_frequency[token] = document_frequency.get(token, 0) + 1

        self._document_count = len(chunks)
        self._average_length = (
            sum(self._document_lengths) / len(self._document_lengths)
            if self._document_lengths
            else 0.0
        )
        self._idf = {
            token: math.log(
                1.0
                + (
                    self._document_count - frequency + 0.5
                )
                / (frequency + 0.5)
            )
            for token, frequency in document_frequency.items()
        }

    def scores(self, query: str) -> np.ndarray:
        query_terms = sorted(set(_tokenize(query)))
        scores = np.zeros(self._document_count, dtype=np.float32)
        if not query_terms:
            return scores
        k1 = 1.5
        b = 0.75
        for index, frequencies in enumerate(self._term_frequencies):
            length = self._document_lengths[index]
            score = 0.0
            for term in query_terms:
                frequency = frequencies.get(term, 0.0)
                if frequency <= 0:
                    continue
                denominator = frequency + k1 * (
                    1.0
                    - b
                    + b
                    * length
                    / max(self._average_length, 1.0)
                )
                score += (
                    self._idf.get(term, 0.0)
                    * frequency
                    * (k1 + 1.0)
                    / denominator
                )
            scores[index] = score
        return scores


def _canonical_carrier(value: Any) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    normalized = _lexical_text(value).replace("-", " ")
    for carrier, aliases in CARRIER_ALIASES.items():
        if any(
            _lexical_text(alias) in normalized
            or normalized in _lexical_text(alias)
            for alias in aliases
        ):
            return carrier
    return None


def _detect_carrier(query: str, carrier: str | None) -> str | None:
    explicit = _canonical_carrier(carrier)
    if explicit:
        return explicit
    return _canonical_carrier(query)


def _detect_zone(query: str, zone: str | None) -> str | None:
    if isinstance(zone, str) and zone in {
        "landside",
        "airside",
        "airside_non_schengen",
    }:
        return zone
    folded_query = _fold(query)
    for candidate in ("airside_non_schengen", "landside", "airside"):
        if any(
            _fold(alias) in folded_query
            for alias in ZONE_ALIASES[candidate]
        ):
            return candidate
    return None


def _zone_matches(raw_zone: Any, requested_zone: str) -> bool:
    if not isinstance(raw_zone, str) or not raw_zone.strip():
        return False
    normalized = _fold(raw_zone).replace("_", " ").replace("-", " ")
    if requested_zone == "landside":
        return "landside" in normalized or "public" in normalized
    if requested_zone == "airside_non_schengen":
        return "airside" in normalized and "non schengen" in normalized
    return "airside" in normalized and "non schengen" not in normalized


def _local_today() -> str:
    try:
        return datetime.now(ZoneInfo("Europe/Bratislava")).date().isoformat()
    except ZoneInfoNotFoundError:
        # Windows Python installations may not ship the IANA database. The
        # configured host timezone is the fallback when that happens.
        return datetime.now(UTC).astimezone().date().isoformat()


def _valid_as_of(value: str | None) -> str:
    candidate = _calendar_date(value)
    return candidate or _local_today()


def _normalise_matrix(vectors: np.ndarray) -> np.ndarray:
    matrix = np.asarray(vectors, dtype=np.float32)
    if matrix.ndim == 1:
        matrix = matrix.reshape(1, -1)
    norms = np.linalg.norm(matrix, axis=1, keepdims=True)
    norms = np.where(norms == 0, 1.0, norms)
    return (matrix / norms).astype(np.float32, copy=False)


def _fare_matches(raw_fare: Any, requested_fare: str | None) -> bool:
    normalized_requested = _lexical_text(requested_fare or "")
    if not normalized_requested:
        return True
    normalized_raw = _lexical_text(str(raw_fare or ""))
    if not normalized_raw:
        return True
    raw_tokens = set(normalized_raw.split())
    if raw_tokens & {"all", "any"}:
        return True
    requested_tokens = normalized_requested.split()
    return all(token in raw_tokens for token in requested_tokens)


class KnowledgeBaseIndex:
    def __init__(
        self,
        chunks: Sequence[KnowledgeChunk],
        embeddings: np.ndarray,
        embedder: EmbeddingBackend,
        corpus_hash: str,
        index_dir: Path,
        include_transit: bool,
    ) -> None:
        self.curated_chunks = list(chunks)
        self.curated_embeddings = _normalise_matrix(embeddings)
        self.embedder = embedder
        self.corpus_hash = corpus_hash
        self.index_dir = index_dir
        self.include_transit = include_transit
        self.user_chunks: list[KnowledgeChunk] = []
        self.user_embeddings = np.empty(
            (0, embedder.dimension),
            dtype=np.float32,
        )
        self._mutation_lock = threading.Lock()
        self._reload_user_layer()

    @property
    def index_path(self) -> Path:
        return self.index_dir / "ksc_rag_index.npz"

    @property
    def metadata_path(self) -> Path:
        return self.index_dir / "ksc_rag_index.meta.json"

    @classmethod
    def load_or_build(
        cls,
        corpus_dir: Path = DEFAULT_CORPUS_DIR,
        index_dir: Path | None = None,
        embedder: EmbeddingBackend | None = None,
        include_transit: bool = False,
    ) -> KnowledgeBaseIndex:
        resolved_index_dir = index_dir or Path(
            os.getenv("AEROLENS_RAG_INDEX_DIR", str(DEFAULT_INDEX_DIR))
        )
        resolved_index_dir.mkdir(parents=True, exist_ok=True)
        active_embedder = embedder or FastEmbedMultilingualE5Small()
        corpus_hash = compute_corpus_hash(corpus_dir)
        cached = cls._load_cached(
            resolved_index_dir,
            active_embedder,
            corpus_hash,
            include_transit,
        )
        if cached is not None:
            chunks, embeddings = cached
            return cls(
                chunks=chunks,
                embeddings=embeddings,
                embedder=active_embedder,
                corpus_hash=corpus_hash,
                index_dir=resolved_index_dir,
                include_transit=include_transit,
            )

        chunks = load_corpus_chunks(corpus_dir, include_transit)
        if not chunks:
            raise ValueError("The KSC RAG corpus produced no active chunks.")
        embeddings = active_embedder.embed_documents(
            [chunk.indexable_text() for chunk in chunks]
        )
        embeddings = _normalise_matrix(embeddings)
        expected_shape = (len(chunks), active_embedder.dimension)
        if embeddings.shape != expected_shape:
            raise ValueError(
                "Embedding matrix shape did not match chunks and dimension: "
                f"{embeddings.shape} != {expected_shape}."
            )
        cls._write_cache(
            resolved_index_dir,
            chunks,
            embeddings,
            active_embedder,
            corpus_hash,
            include_transit,
        )
        return cls(
            chunks=chunks,
            embeddings=embeddings,
            embedder=active_embedder,
            corpus_hash=corpus_hash,
            index_dir=resolved_index_dir,
            include_transit=include_transit,
        )

    @classmethod
    def _load_cached(
        cls,
        index_dir: Path,
        embedder: EmbeddingBackend,
        corpus_hash: str,
        include_transit: bool,
    ) -> tuple[list[KnowledgeChunk], np.ndarray] | None:
        index_path = index_dir / "ksc_rag_index.npz"
        metadata_path = index_dir / "ksc_rag_index.meta.json"
        if not index_path.is_file() or not metadata_path.is_file():
            return None
        try:
            metadata = _load_json(metadata_path)
        except (OSError, ValueError):
            return None
        if metadata.get("format_version") != INDEX_FORMAT_VERSION:
            return None
        if metadata.get("model_name") != embedder.model_name:
            return None
        if metadata.get("model_version") != embedder.model_version:
            return None
        if metadata.get("dimension") != embedder.dimension:
            return None
        if metadata.get("prep_settings") != embedder.prep_settings:
            return None
        if metadata.get("corpus_hash") != corpus_hash:
            return None
        if metadata.get("include_transit") is not include_transit:
            return None
        if metadata.get("index_sha256") != _sha256_file(index_path):
            return None

        try:
            with np.load(index_path, allow_pickle=False) as archive:
                embeddings = np.asarray(
                    archive["embeddings"],
                    dtype=np.float32,
                )
            chunks = [
                KnowledgeChunk.from_dict(chunk)
                for chunk in metadata.get("chunks", [])
            ]
        except (OSError, ValueError, TypeError, KeyError):
            return None
        if embeddings.shape != (len(chunks), embedder.dimension):
            return None
        return chunks, embeddings

    @classmethod
    def _write_cache(
        cls,
        index_dir: Path,
        chunks: Sequence[KnowledgeChunk],
        embeddings: np.ndarray,
        embedder: EmbeddingBackend,
        corpus_hash: str,
        include_transit: bool,
    ) -> None:
        index_dir.mkdir(parents=True, exist_ok=True)
        index_path = index_dir / "ksc_rag_index.npz"
        metadata_path = index_dir / "ksc_rag_index.meta.json"
        temp_index = index_dir / "ksc_rag_index.npz.tmp"
        temp_metadata = index_dir / "ksc_rag_index.meta.json.tmp"

        with temp_index.open("wb") as handle:
            np.savez(handle, embeddings=np.asarray(embeddings, dtype=np.float32))
        metadata = {
            "format_version": INDEX_FORMAT_VERSION,
            "model_name": embedder.model_name,
            "model_version": embedder.model_version,
            "dimension": embedder.dimension,
            "prep_settings": embedder.prep_settings,
            "corpus_hash": corpus_hash,
            "include_transit": include_transit,
            "index_sha256": _sha256_file(temp_index),
            "chunk_count": len(chunks),
            "chunks": [chunk.as_dict() for chunk in chunks],
        }
        with temp_metadata.open("w", encoding="utf-8") as handle:
            json.dump(metadata, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
        os.replace(temp_index, index_path)
        os.replace(temp_metadata, metadata_path)

    def _rebuild_combined(self) -> None:
        self.chunks = [*self.curated_chunks, *self.user_chunks]
        if self.user_chunks:
            self.embeddings = _normalise_matrix(
                np.vstack(
                    [self.curated_embeddings, self.user_embeddings]
                )
            )
        else:
            self.embeddings = self.curated_embeddings
        self._bm25 = _BM25Scorer(self.chunks)

    def _reload_user_layer(self) -> None:
        with self._mutation_lock:
            chunks = load_user_chunks() if user_documents_enabled() else []
            if chunks:
                embeddings = self.embedder.embed_documents(
                    [chunk.indexable_text() for chunk in chunks]
                )
            else:
                embeddings = np.empty(
                    (0, self.embedder.dimension),
                    dtype=np.float32,
                )
            self.user_chunks = chunks
            self.user_embeddings = _normalise_matrix(embeddings)
            self._rebuild_combined()

    def add_user_document(self, payload: dict[str, Any]) -> dict[str, Any]:
        document = save_user_document(payload)
        chunks = user_chunks_for_document(document)
        try:
            embeddings = self.embedder.embed_documents(
                [chunk.indexable_text() for chunk in chunks]
            )
        except Exception:
            remove_user_document(document.id)
            raise
        with self._mutation_lock:
            self.user_chunks.extend(chunks)
            self.user_embeddings = _normalise_matrix(
                np.vstack([self.user_embeddings, embeddings])
            )
            self._rebuild_combined()
        return document.summary()

    def delete_user_document(self, document_id: str) -> dict[str, Any]:
        document = remove_user_document(document_id)
        with self._mutation_lock:
            kept = [
                (chunk, embedding)
                for chunk, embedding in zip(
                    self.user_chunks,
                    self.user_embeddings,
                    strict=False,
                )
                if chunk.user_document_id != document_id
            ]
            self.user_chunks = [chunk for chunk, _ in kept]
            if kept:
                self.user_embeddings = _normalise_matrix(
                    np.vstack([embedding for _, embedding in kept])
                )
            else:
                self.user_embeddings = np.empty(
                    (0, self.embedder.dimension),
                    dtype=np.float32,
                )
            self._rebuild_combined()
        return document.summary()

    def _resolve_user_conflicts(
        self,
        hits: list[KnowledgeSearchHit],
    ) -> tuple[list[KnowledgeSearchHit], list[str]]:
        kept: list[KnowledgeSearchHit] = []
        conflicts: list[str] = []
        for hit in hits:
            if hit.chunk.origin == "user" and any(
                _documents_overlap(hit.chunk, curated_chunk)
                for curated_chunk in self.curated_chunks
            ):
                conflicts.append(
                    "A document added by you closely matched a verified "
                    "curated source. The verified curated source was used "
                    "instead; the added document is not treated as official."
                )
                continue
            kept.append(hit)
        return kept, conflicts

    def _eligible_indices(
        self,
        carrier: str | None,
        fare: str | None,
        zone: str | None,
        as_of_date: str,
    ) -> list[int]:
        eligible: list[int] = []
        for index, chunk in enumerate(self.chunks):
            if chunk.valid_until and chunk.valid_until < as_of_date:
                continue
            if chunk.valid_from and chunk.valid_from > as_of_date:
                continue

            chunk_carrier = _canonical_carrier(
                chunk.applicability.get("carrier")
            )
            if (
                chunk.category == "airline_rules"
                and carrier
                and chunk_carrier
                and chunk_carrier != carrier
            ):
                continue

            if (
                chunk.category == "airline_rules"
                and fare
                and not _fare_matches(
                    chunk.applicability.get("fare"),
                    fare,
                )
            ):
                continue

            raw_zone = chunk.applicability.get("access_zone")
            if zone and raw_zone and not _zone_matches(raw_zone, zone):
                continue
            eligible.append(index)
        return eligible

    def _needs_carrier_clarification(
        self,
        query: str,
        carrier: str | None,
    ) -> tuple[bool, str | None]:
        if carrier:
            return False, None
        normalized_query = _lexical_text(query)
        if not any(
            _fold(trigger) in normalized_query
            for trigger in DEPENDENT_RULE_TRIGGERS
        ):
            return False, None
        carriers = {
            resolved
            for chunk in self.chunks
            if chunk.category == "airline_rules"
            for resolved in [
                _canonical_carrier(chunk.applicability.get("carrier"))
            ]
            if resolved is not None
        }
        if len(carriers) < 2:
            return False, None
        return (
            True,
            "Carrier and fare rules conflict. Ask which operating carrier "
            "and fare type the passenger has before giving the limit.",
        )

    def _exact_phrase_boost(self, chunk: KnowledgeChunk, query: str) -> float:
        normalized_query = _lexical_text(query)
        if not normalized_query:
            return 0.0
        fields = {
            "title": _lexical_text(chunk.title),
            "keywords": _lexical_text(" ".join(chunk.keywords)),
            "places_aliases": _lexical_text(
                " ".join(chunk.places_aliases)
            ),
            "text": _lexical_text(chunk.text),
        }
        boost = 0.0
        for phrase in EXACT_PHRASES:
            normalized_phrase = _lexical_text(phrase)
            if (
                normalized_phrase
                and f" {normalized_phrase} " in f" {normalized_query} "
            ):
                for field_name, weight in (
                    ("title", 0.010),
                    ("places_aliases", 0.009),
                    ("keywords", 0.007),
                    ("text", 0.004),
                ):
                    if f" {normalized_phrase} " in f" {fields[field_name]} ":
                        boost += weight
        return boost

    def search_knowledge(
        self,
        query: str,
        carrier: str | None = None,
        fare: str | None = None,
        zone: str | None = None,
        as_of_date: str | None = None,
        top_k: int = DEFAULT_TOP_K,
    ) -> KnowledgeSearchOutcome:
        query = query.strip()
        if not query:
            return KnowledgeSearchOutcome(status="no_match", hits=[])
        # E5 similarities are not probabilities. Reject clearly unrelated
        # cooking/sports requests, without requiring every legitimate query
        # to contain a literal airport keyword.
        if not _has_airport_context(query) and re.search(
            r"\b(recipe\w*|uvar\w*|polievk\w*|football|futbal\w*|horoscope\w*)\b",
            _lexical_text(query),
        ):
            return KnowledgeSearchOutcome(status="no_match", hits=[])

        resolved_carrier = _detect_carrier(query, carrier)
        resolved_zone = _detect_zone(query, zone)
        resolved_as_of = _valid_as_of(as_of_date)
        eligible = self._eligible_indices(
            carrier=resolved_carrier,
            fare=fare,
            zone=resolved_zone,
            as_of_date=resolved_as_of,
        )
        if not eligible:
            return KnowledgeSearchOutcome(status="no_match", hits=[])

        search_query = _expand_search_query(query)
        concepts = _query_concepts(query)
        query_embedding = self.embedder.embed_query(search_query)
        semantic_scores = self.embeddings @ query_embedding
        lexical_scores = self._bm25.scores(search_query)
        eligible_array = np.asarray(eligible, dtype=np.int64)
        eligible_semantic = semantic_scores[eligible_array]
        eligible_lexical = lexical_scores[eligible_array]

        semantic_order = [
            int(eligible_array[position])
            for position in np.argsort(-eligible_semantic)[:40]
        ]
        lexical_order = [
            int(eligible_array[position])
            for position in np.argsort(-eligible_lexical)[:40]
            if eligible_lexical[position] > 0
        ]
        semantic_rank = {
            index: rank
            for rank, index in enumerate(semantic_order, start=1)
        }
        lexical_rank = {
            index: rank
            for rank, index in enumerate(lexical_order, start=1)
        }

        best_semantic = float(np.max(eligible_semantic))
        best_lexical = float(np.max(eligible_lexical))
        best_exact = max(
            (
                self._exact_phrase_boost(self.chunks[index], query)
                for index in eligible
            ),
            default=0.0,
        )
        sufficient = (
            best_exact > 0
            or (best_semantic >= 0.78 and best_lexical >= 0.25)
            or best_semantic >= 0.81
            or best_lexical >= 4.5
        )
        if not sufficient:
            return KnowledgeSearchOutcome(status="no_match", hits=[])

        candidates: dict[int, KnowledgeSearchHit] = {}
        for index in set(semantic_order) | set(lexical_order):
            exact_boost = self._exact_phrase_boost(self.chunks[index], query)
            fused_score = 0.0
            if index in semantic_rank:
                fused_score += 2.0 / (60 + semantic_rank[index])
            if index in lexical_rank:
                fused_score += 2.0 / (60 + lexical_rank[index])
            fused_score += exact_boost
            fused_score += _topic_boost(self.chunks[index], concepts)
            if self.chunks[index].mvp_priority:
                fused_score += 0.0005
            if self.chunks[index].category == "airline_rules":
                chunk_carrier = _canonical_carrier(
                    self.chunks[index].applicability.get("carrier")
                )
                if resolved_carrier and chunk_carrier == resolved_carrier:
                    fused_score += 0.0015
                normalized_fare = _lexical_text(fare or "")
                if normalized_fare and _fare_matches(
                    self.chunks[index].applicability.get("fare"),
                    fare,
                ):
                    fused_score += 0.001
            raw_zone = self.chunks[index].applicability.get("access_zone")
            if resolved_zone and raw_zone and _zone_matches(
                raw_zone, resolved_zone
            ):
                fused_score += 0.001
            candidates[index] = KnowledgeSearchHit(
                chunk=self.chunks[index],
                semantic_score=float(semantic_scores[index]),
                lexical_score=float(lexical_scores[index]),
                exact_phrase_boost=exact_boost,
                fused_score=fused_score,
            )

        deduped: dict[str, KnowledgeSearchHit] = {}
        for hit in sorted(
            candidates.values(),
            key=lambda candidate: candidate.fused_score,
            reverse=True,
        ):
            origin_id = hit.chunk.origin_fragment_id
            current = deduped.get(origin_id)
            if current is None or hit.fused_score > current.fused_score:
                deduped[origin_id] = hit
        ranked_hits = sorted(
            deduped.values(),
            key=lambda candidate: candidate.fused_score,
            reverse=True,
        )
        result_limit = max(1, min(10, top_k))
        hits = ranked_hits[:result_limit]
        # Reciprocal-rank fusion can bury a strong lexical match when the
        # embedding score is noisy, especially for a newly added document.
        # Keep the best hit from each layer when it clearly matches.
        for origin in ("curated", "user"):
            best = next(
                (
                    candidate
                    for candidate in ranked_hits
                    if candidate.chunk.origin == origin
                ),
                None,
            )
            if best is None or any(hit is best for hit in hits):
                continue
            if not (
                best.lexical_score >= 4.5
                or best.semantic_score >= 0.81
            ):
                continue
            if len(hits) >= result_limit:
                hits = [*hits[: result_limit - 1], best]
                hits.sort(
                    key=lambda candidate: candidate.fused_score,
                    reverse=True,
                )
            else:
                hits.append(best)
        hits, user_conflicts = self._resolve_user_conflicts(hits)

        needs_clarification, clarification_reason = (
            self._needs_carrier_clarification(query, resolved_carrier)
        )
        known_gaps = [
            hit.chunk.uncertainty_notes
            for hit in hits
            if hit.chunk.uncertainty_notes
            and (
                "gap" in hit.chunk.origin_fragment_id
                or hit.chunk.retrieval_status != "full"
            )
        ][:5]
        conflicts = [
            hit.chunk.uncertainty_notes
            for hit in hits
            if hit.chunk.uncertainty_notes
            and "conflict" in hit.chunk.content_nature
        ][:5]
        conflicts.extend(user_conflicts)
        return KnowledgeSearchOutcome(
            status="match",
            hits=hits,
            needs_clarification=needs_clarification,
            clarification_reason=clarification_reason,
            known_gaps=known_gaps,
            conflicts=conflicts,
        )


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


_DEFAULT_INDEX: KnowledgeBaseIndex | None = None
_DEFAULT_INDEX_LOCK = threading.Lock()


def get_default_knowledge_index() -> KnowledgeBaseIndex:
    global _DEFAULT_INDEX
    if _DEFAULT_INDEX is None:
        with _DEFAULT_INDEX_LOCK:
            if _DEFAULT_INDEX is None:
                _DEFAULT_INDEX = KnowledgeBaseIndex.load_or_build()
    return _DEFAULT_INDEX


def reset_default_knowledge_index() -> None:
    global _DEFAULT_INDEX
    _DEFAULT_INDEX = None


def add_user_document(payload: dict[str, Any]) -> dict[str, Any]:
    return get_default_knowledge_index().add_user_document(payload)


def delete_user_document(document_id: str) -> dict[str, Any]:
    return get_default_knowledge_index().delete_user_document(document_id)


def search_knowledge(
    query: str,
    carrier: str | None = None,
    fare: str | None = None,
    zone: str | None = None,
    as_of_date: str | None = None,
    top_k: int = DEFAULT_TOP_K,
) -> KnowledgeSearchOutcome:
    return get_default_knowledge_index().search_knowledge(
        query=query,
        carrier=carrier,
        fare=fare,
        zone=zone,
        as_of_date=as_of_date,
        top_k=top_k,
    )


def source_metadata_for_ids(
    source_ids: Sequence[str],
    corpus_dir: Path = DEFAULT_CORPUS_DIR,
) -> list[dict[str, Any]]:
    approved_sources = load_source_registry(corpus_dir)
    metadata: list[dict[str, Any]] = []
    seen: set[str] = set()
    for source_id in source_ids:
        if source_id in seen:
            continue
        source = approved_sources.get(source_id)
        if source is None:
            continue
        seen.add(source_id)
        url = _truncate(source.get("url"), 1000)
        checked_date = _calendar_date(source.get("prior_checked_on"))
        published_date = _calendar_date(source.get("published_at"))
        retrieved_at = _utc_timestamp(source.get("retrieved_at"))
        notes = _truncate(source.get("notes"), 500)
        if not (retrieved_at or checked_date or published_date):
            continue
        item: dict[str, Any] = {
            "id": source_id,
            "type": "official" if url else "computed",
            "label": _truncate(source.get("title"), 160) or source_id,
            "synthetic": False,
            "retrievedAt": retrieved_at,
            "updatedAt": _utc_timestamp(source.get("updated_at")),
            "retrievalStatus": _normalise_retrieval_status(
                source.get("retrieval_status")
            ),
        }
        if url:
            item["url"] = url
        if checked_date:
            item["checkedDate"] = checked_date
        if published_date:
            item["publishedDate"] = published_date
        if notes:
            item["notes"] = notes
        metadata.append(item)
    return metadata
