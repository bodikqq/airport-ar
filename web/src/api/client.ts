import {
  CONTRACT_VERSION,
  validateChatResponse,
  validateDestinationLookup,
  validateErrorResponse,
  validateFlightInfo,
  validateHealth,
  validateMap,
  validateSourceWhitelist,
  validateUserDocument,
} from "@aerolens/shared";
import type {
  CalibratedMapPosition,
  ChatContext,
  ChatRequest,
  ChatResponse,
  DestinationLookupResponse,
  FlightInfoResponse,
  HealthResponse,
  NavigationMap,
  SourceWhitelistResponse,
  UserDocumentRequest,
  UserDocumentSummary,
  ValidationResult,
} from "@aerolens/shared";

const API_BASE = "/api/v1";
const REQUEST_TIMEOUT_MS = 10_000;

function isGatewayUnavailableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

export class ApiClientError extends Error {
  readonly kind: "network" | "http" | "validation";
  readonly code?: string;

  constructor(
    kind: "network" | "http" | "validation",
    message: string,
    code?: string,
  ) {
    super(message);
    this.name = "ApiClientError";
    this.kind = kind;
    this.code = code;
  }
}

async function readJson(
  response: Response,
  isTimedOut: () => boolean,
): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (
      isTimedOut() ||
      isAbortError(error) ||
      isGatewayUnavailableStatus(response.status)
    ) {
      throw new ApiClientError(
        "network",
        `The API is unavailable (HTTP ${response.status}). Start Uvicorn and try again.`,
      );
    }
    throw new ApiClientError(
      "validation",
      `The API returned a non-JSON response (HTTP ${response.status}).`,
    );
  }
}

function expectValid<T>(
  result: ValidationResult<T>,
  contractName: string,
): T {
  if (!result.valid || result.value === undefined) {
    const firstIssue = result.issues[0]?.message ?? "unknown validation failure";
    throw new ApiClientError(
      "validation",
      `${contractName} did not match the shared contract: ${firstIssue}`,
    );
  }
  return result.value;
}

async function fetchJson(
  path: string,
  init?: RequestInit,
  externalSignal?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const abortFromExternal = () => controller.abort();
  if (externalSignal?.aborted) {
    controller.abort();
  } else {
    externalSignal?.addEventListener("abort", abortFromExternal, {
      once: true,
    });
  }

  try {
    let response: Response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        ...init,
        signal: controller.signal,
      });
    } catch {
      throw new ApiClientError(
        "network",
        "The local API is unavailable. Start Uvicorn and try again.",
      );
    }

    const body = await readJson(response, () => timedOut);
    if (!response.ok) {
      const error = validateErrorResponse(body);
      if (error.valid && error.value !== undefined) {
        throw new ApiClientError(
          "http",
          error.value.error.message,
          error.value.error.code,
        );
      }
      throw new ApiClientError(
        "http",
        `The API returned HTTP ${response.status} without a valid structured error.`,
      );
    }
    return body;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", abortFromExternal);
  }
}

export async function getHealth(): Promise<HealthResponse> {
  return expectValid(validateHealth(await fetchJson("/health")), "Health response");
}

export async function getMap(): Promise<NavigationMap> {
  return expectValid(validateMap(await fetchJson("/map")), "Map response");
}

export async function getSourceWhitelist(): Promise<SourceWhitelistResponse> {
  return expectValid(
    validateSourceWhitelist(await fetchJson("/sources/whitelist")),
    "Source whitelist response",
  );
}

export async function addUserDocument(
  request: UserDocumentRequest,
): Promise<UserDocumentSummary> {
  return expectValid(
    validateUserDocument(
      await fetchJson("/sources/user-documents", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(request),
      }),
    ),
    "User document response",
  );
}

export async function deleteUserDocument(
  documentId: string,
): Promise<UserDocumentSummary> {
  return expectValid(
    validateUserDocument(
      await fetchJson(
        `/sources/user-documents/${encodeURIComponent(documentId)}`,
        {
          method: "DELETE",
          headers: { Accept: "application/json" },
        },
      ),
    ),
    "User document response",
  );
}

export async function lookupDestinations(
  query: string,
): Promise<DestinationLookupResponse> {
  const params = new URLSearchParams({ query });
  return expectValid(
    validateDestinationLookup(await fetchJson(`/destinations/lookup?${params}`)),
    "Destination lookup response",
  );
}

export async function getFlightInfo(
  flightId: string,
): Promise<FlightInfoResponse> {
  return expectValid(
    validateFlightInfo(
      await fetchJson(`/flights/${encodeURIComponent(flightId)}`),
    ),
    "Flight response",
  );
}

export async function sendChatRequest(
  request: ChatRequest,
  signal?: AbortSignal,
): Promise<ChatResponse> {
  return expectValid(
    validateChatResponse(
      await fetchJson(
        "/assistant/chat",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(request),
        },
        signal,
      ),
    ),
    "Assistant response",
  );
}

export async function sendChat(
  message: string,
  calibratedPosition?: CalibratedMapPosition,
  context?: ChatContext,
  signal?: AbortSignal,
): Promise<ChatResponse> {
  return sendChatRequest(
    {
      contractVersion: CONTRACT_VERSION,
      message,
      ...(calibratedPosition === undefined ? {} : { calibratedPosition }),
      ...(context === undefined ? {} : { context }),
    },
    signal,
  );
}
