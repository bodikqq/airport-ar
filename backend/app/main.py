from __future__ import annotations

from contextlib import asynccontextmanager
import hmac
import json
import logging
import os
from typing import Annotated, Any
from uuid import uuid4

from fastapi import FastAPI, Path, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.concurrency import run_in_threadpool
from .speech import MAX_AUDIO_BYTES, SpeechError, transcribe

from .contracts import (
    CONTRACT_VERSION,
    ContractIssue,
    ContractValidationError,
    require_valid_contract,
    validate_contract,
)
from .data import (
    DEMO_AIRPORT_INFO,
    DEMO_FLIGHT_RESPONSE,
    DEMO_MAP,
    airport_guidance_source,
)
from .llm_provider import LiveProviderError, live_chat_response
from .mock_assistant import lookup_destinations, mock_chat_response, utc_now
from .models import ChatRequest
from .rag_index import (
    UserDocumentError,
    add_user_document,
    delete_user_document,
    get_default_knowledge_index,
    user_documents_enabled,
)
from .sources import build_source_whitelist


logger = logging.getLogger("aerolens.api")
MODE = os.getenv("AEROLENS_MODE", "mock").strip().lower() or "mock"
if MODE not in {"mock", "live"}:
    raise RuntimeError("AEROLENS_MODE must be 'mock' or 'live'.")


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    if user_documents_enabled():
        try:
            await run_in_threadpool(get_default_knowledge_index)
        except Exception:
            logger.exception(
                "User-document index layer could not be warmed at startup"
            )
    yield


app = FastAPI(
    title="AeroLens API",
    version=CONTRACT_VERSION,
    description=(
        "AeroLens shared-contract API. Serves deterministic mock responses "
        "in mock mode and live assistant responses via the configured LLM "
        "provider in live mode."
    ),
    lifespan=_lifespan,
)

_cors_origins = [
    origin.strip()
    for origin in os.getenv("AEROLENS_CORS_ORIGINS", "").split(",")
    if origin.strip()
]
if _cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors_origins,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=[
            "Content-Type",
            "Accept",
            "Authorization",
            "X-AeroLens-Admin-Token",
        ],
    )

MAX_CHAT_BODY_BYTES = 64 * 1024
MAX_USER_DOCUMENT_BODY_BYTES = 420 * 1024
USER_DOCUMENT_ADMIN_HEADER = "x-aerolens-admin-token"


def _request_id() -> str:
    return f"req-{uuid4().hex[:16]}"


def _details(issues: list[ContractIssue]) -> list[dict[str, str]]:
    return [
        {
            "field": issue.path,
            "message": issue.message,
        }
        for issue in issues[:20]
    ]


def _error_payload(
    code: str,
    message: str,
    request_id: str,
    details: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    error: dict[str, Any] = {
        "code": code,
        "message": message,
        "requestId": request_id,
    }
    if details:
        error["details"] = details
    payload = {
        "contractVersion": CONTRACT_VERSION,
        "error": error,
    }
    require_valid_contract("error", payload)
    return payload


def _error_response(
    status_code: int,
    code: str,
    message: str,
    request_id: str | None = None,
    details: list[dict[str, str]] | None = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=_error_payload(
            code=code,
            message=message,
            request_id=request_id or _request_id(),
            details=details,
        ),
    )


def _validated_response(
    payload: dict[str, Any],
    contract_name: str,
    status_code: int = 200,
) -> JSONResponse:
    require_valid_contract(contract_name, payload)
    return JSONResponse(content=payload, status_code=status_code)


def _reject_non_finite_json_constant(value: str) -> None:
    raise ValueError(f"Non-finite JSON number is not allowed: {value}.")


@app.exception_handler(RequestValidationError)
async def request_validation_error(
    request: Request,
    exc: RequestValidationError,
) -> JSONResponse:
    details = []
    for error in exc.errors()[:20]:
        location = [
            str(part)
            for part in error["loc"]
            if part not in {"body", "query", "path"}
        ]
        details.append(
            {
                "field": ".".join(location) or "request",
                "message": error["msg"],
            }
        )
    return _error_response(
        status_code=422,
        code="INVALID_REQUEST",
        message="The request did not match the published API contract.",
        details=details,
    )


@app.exception_handler(StarletteHTTPException)
async def http_error(
    request: Request,
    exc: StarletteHTTPException,
) -> JSONResponse:
    code = "INVALID_REQUEST" if exc.status_code < 500 else "INTERNAL_ERROR"
    return _error_response(
        status_code=exc.status_code,
        code=code,
        message=str(exc.detail),
    )


@app.exception_handler(ContractValidationError)
async def contract_error(
    request: Request,
    exc: ContractValidationError,
) -> JSONResponse:
    logger.error("Generated contract validation failure: %s", exc)
    return _error_response(
        status_code=500,
        code="CONTRACT_VALIDATION_FAILED",
        message="A generated response failed the shared contract.",
        details=_details(list(exc.issues)),
    )


@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled API failure", exc_info=exc)
    return _error_response(
        status_code=500,
        code="INTERNAL_ERROR",
        message="The API could not complete the request.",
    )


@app.get("/api/v1/health")
def health() -> JSONResponse:
    return _validated_response(
        {
            "contractVersion": CONTRACT_VERSION,
            "status": "ok",
            "mode": MODE,
            "service": "aerolens-api",
        },
        "health",
    )


@app.get("/api/v1/map")
def map_data() -> JSONResponse:
    return _validated_response(DEMO_MAP, "map")


@app.get("/api/v1/sources/whitelist")
def source_whitelist() -> JSONResponse:
    return _validated_response(
        build_source_whitelist(),
        "source-whitelist",
    )


def _admin_token_from_request(request: Request) -> str:
    direct = request.headers.get(USER_DOCUMENT_ADMIN_HEADER)
    if direct:
        return direct.strip()
    authorization = request.headers.get("authorization", "")
    if authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    return ""


def _user_document_guard(request: Request) -> JSONResponse | None:
    if not user_documents_enabled():
        return _error_response(
            404,
            "INVALID_REQUEST",
            "User-provided documents are not enabled on this server.",
        )
    required_token = os.getenv("AEROLENS_ADMIN_TOKEN", "").strip()
    if required_token and not hmac.compare_digest(
        _admin_token_from_request(request),
        required_token,
    ):
        return _error_response(
            403,
            "INVALID_REQUEST",
            "A valid administrator token is required for this operation.",
        )
    return None


async def _read_user_document_payload(
    request: Request,
) -> dict[str, Any] | JSONResponse:
    raw_body = await request.body()
    if len(raw_body) > MAX_USER_DOCUMENT_BODY_BYTES:
        return _error_response(
            413,
            "INVALID_REQUEST",
            "The document request body is too large.",
        )
    try:
        payload = json.loads(
            raw_body.decode("utf-8"),
            parse_constant=_reject_non_finite_json_constant,
        )
    except (UnicodeDecodeError, ValueError):
        return _error_response(
            422,
            "INVALID_REQUEST",
            "The document request body must be valid JSON.",
        )
    if not isinstance(payload, dict):
        return _error_response(
            422,
            "INVALID_REQUEST",
            "The document request body must be a JSON object.",
        )
    issues = validate_contract("user-document-request", payload)
    if issues:
        return _error_response(
            422,
            "INVALID_REQUEST",
            "The document request did not match the published contract.",
            details=_details(issues),
        )
    return payload


@app.post("/api/v1/sources/user-documents")
async def create_user_document(request: Request) -> JSONResponse:
    guard = _user_document_guard(request)
    if guard is not None:
        return guard
    payload = await _read_user_document_payload(request)
    if isinstance(payload, JSONResponse):
        return payload
    try:
        summary = await run_in_threadpool(add_user_document, payload)
    except UserDocumentError as exc:
        return _error_response(
            422,
            "INVALID_REQUEST",
            exc.message,
            details=[{"field": exc.field, "message": exc.message}],
        )
    except Exception:
        logger.exception("User document indexing failed")
        return _error_response(
            503,
            "INTERNAL_ERROR",
            "The document could not be indexed. Try again.",
        )
    return _validated_response(summary, "user-document", status_code=201)


@app.delete("/api/v1/sources/user-documents/{document_id}")
async def remove_user_document(document_id: str, request: Request) -> JSONResponse:
    guard = _user_document_guard(request)
    if guard is not None:
        return guard
    if (
        len(document_id) > 64
        or not document_id.startswith("user-")
        or not document_id[5:].replace("-", "").isalnum()
    ):
        return _error_response(
            404,
            "INVALID_REQUEST",
            "The requested user document does not exist.",
        )
    try:
        summary = await run_in_threadpool(delete_user_document, document_id)
    except KeyError:
        return _error_response(
            404,
            "INVALID_REQUEST",
            "The requested user document does not exist.",
        )
    except Exception:
        logger.exception("User document deletion failed")
        return _error_response(
            503,
            "INTERNAL_ERROR",
            "The document could not be removed. Try again.",
        )
    return _validated_response(summary, "user-document")


@app.get("/api/v1/destinations/lookup")
def destination_lookup(
    query: Annotated[str, Query(min_length=1, max_length=120)],
) -> JSONResponse:
    return _validated_response(
        lookup_destinations(query),
        "destination-lookup",
    )


@app.get("/api/v1/flights/{flight_id}")
def flight_info(
    flight_id: Annotated[
        str,
        Path(min_length=2, max_length=32, pattern=r"^[A-Z0-9][A-Z0-9-]{1,31}$"),
    ],
) -> JSONResponse:
    if flight_id != DEMO_FLIGHT_RESPONSE["flight"]["id"]:
        return _error_response(
            status_code=404,
            code="FLIGHT_NOT_FOUND",
            message=f'No mock flight is available for "{flight_id}".',
        )
    return _validated_response(
        {
            **DEMO_FLIGHT_RESPONSE,
            "generatedAt": utc_now(),
        },
        "flight-info",
    )


@app.get("/api/v1/airport-information")
def airport_information(
    query: Annotated[str, Query(min_length=1, max_length=240)],
) -> JSONResponse:
    payload = {
        "contractVersion": CONTRACT_VERSION,
        "query": query,
        "answer": (
            "This is a mock airport guidance response. Use the known "
            "destination lookup for fixture places; live airport information "
            "is not connected."
        ),
        "synthetic": True,
        "sources": [airport_guidance_source()],
        "generatedAt": utc_now(),
    }
    return _validated_response(payload, "airport-info")


@app.post("/api/v1/assistant/transcribe")
async def transcribe_audio(request: Request, language: str = "auto") -> JSONResponse:
    payload = bytearray()
    async for chunk in request.stream():
        payload.extend(chunk)
        if len(payload) > MAX_AUDIO_BYTES:
            return _error_response(413, "INVALID_REQUEST", "Audio exceeds 5 MB.")
    try:
        result = await run_in_threadpool(transcribe, bytes(payload), language)
    except SpeechError as exc:
        return _error_response(422, "INVALID_REQUEST", str(exc))
    except Exception:
        logger.exception("Speech recognition failed")
        return _error_response(503, "INTERNAL_ERROR", "Speech recognition is unavailable. Try again or type your question.")
    return JSONResponse(result)


@app.post("/api/v1/assistant/chat")
async def assistant_chat(request: Request) -> JSONResponse:
    raw_body = await request.body()
    if len(raw_body) > MAX_CHAT_BODY_BYTES:
        return _error_response(
            status_code=413,
            code="INVALID_REQUEST",
            message=(
                f"The chat request body exceeds {MAX_CHAT_BODY_BYTES} bytes."
            ),
        )

    try:
        payload = json.loads(
            raw_body.decode("utf-8"),
            parse_constant=_reject_non_finite_json_constant,
        )
    except (UnicodeDecodeError, ValueError):
        return _error_response(
            status_code=422,
            code="INVALID_REQUEST",
            message="The chat request body must be valid JSON.",
        )

    issues = validate_contract("chat-request", payload)
    if issues:
        return _error_response(
            status_code=422,
            code="INVALID_REQUEST",
            message="The chat request did not match the published contract.",
            details=_details(issues),
        )

    try:
        body = ChatRequest.model_validate(payload)
    except ValidationError as exc:
        details = [
            {
                "field": ".".join(
                    str(part)
                    for part in error["loc"]
                    if part not in {"body"}
                )
                or "request",
                "message": error["msg"],
            }
            for error in exc.errors()[:20]
        ]
        return _error_response(
            status_code=422,
            code="INVALID_REQUEST",
            message="The chat request could not be normalized.",
            details=details,
        )

    demo_flight_id = (
        body.context.demo_flight_id if body.context is not None else None
    )
    conversation_id = (
        body.context.conversation_id if body.context is not None else None
    )
    calibrated_position = payload.get("calibratedPosition")
    if MODE == "mock":
        response = mock_chat_response(body.message, demo_flight_id)
    else:
        try:
            response = live_chat_response(
                message=body.message,
                demo_flight_id=demo_flight_id,
                conversation_id=conversation_id,
                calibrated_position=calibrated_position,
            )
        except LiveProviderError as exc:
            return _error_response(
                status_code=exc.status_code,
                code=exc.code,
                message=exc.message,
            )
    return _validated_response(response, "chat-response")
