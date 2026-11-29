import {
  AssistantService,
  NavigationService,
  validateCalibratedPosition,
  validateChatResponse,
  validateMap,
} from "@aerolens/shared";
import type {
  AssistantTurn,
  CalibratedMapPosition,
  ChatResponse,
  Destination,
  NavigationAction,
  NavigationActionResult,
  NavigationMap,
  NavigationState,
  SourceMetadata,
} from "@aerolens/shared";
import bundledCalibratedPosition from "@aerolens/shared/fixtures/v1/demo-calibrated-position.json";
import bundledChatFixture from "@aerolens/shared/fixtures/v1/demo-chat-response.json";
import bundledMapFixture from "@aerolens/shared/fixtures/v1/demo-map.json";

import {
  ApiClientError,
  getHealth,
  getMap,
  sendChatRequest,
} from "./api/client";
import "./styles.css";
import { initSourceWhitelist } from "./source-whitelist";
import { VoiceInput as WebVoiceInput } from "./voice";

const chatForm = requireElement<HTMLFormElement>("chat-form");
const messageInput = requireElement<HTMLInputElement>("message");
const submitButton = requireElement<HTMLButtonElement>("submit-button");
const requestState = requireElement<HTMLDivElement>("request-state");
const responsePanel = requireElement<HTMLElement>("response");
const responseOrigin = requireElement<HTMLParagraphElement>("response-origin");
const responseMode = requireElement<HTMLSpanElement>("response-mode");
const responseMessage = requireElement<HTMLParagraphElement>("response-message");
const responseAction = requireElement<HTMLDivElement>("response-action");
const responseSources = requireElement<HTMLUListElement>("response-sources");
const errorPanel = requireElement<HTMLDivElement>("error-panel");
const errorTitle = requireElement<HTMLElement>("error-title");
const errorMessage = requireElement<HTMLParagraphElement>("error-message");
const apiStatus = requireElement<HTMLSpanElement>("api-status");
const dataStatus = document.querySelector<HTMLDivElement>(".data-status");
const destinationList = requireElement<HTMLDivElement>("destination-list");
const destinationCount = requireElement<HTMLSpanElement>("destination-count");
const mapProvenance = requireElement<HTMLDivElement>("map-provenance");
const navigationStatus = requireElement<HTMLSpanElement>("navigation-status");
const navigationBody = requireElement<HTMLDivElement>("navigation-body");
const cancelRouteButton =
  requireElement<HTMLButtonElement>("cancel-route-button");

initSourceWhitelist({
  dialog: requireElement<HTMLDialogElement>("source-whitelist-dialog"),
  openButton: requireElement<HTMLButtonElement>("source-whitelist-button"),
  closeButton: requireElement<HTMLButtonElement>("source-whitelist-close"),
  status: requireElement<HTMLElement>("source-whitelist-status"),
  counts: requireElement<HTMLElement>("source-whitelist-counts"),
  filter: requireElement<HTMLInputElement>("source-whitelist-filter"),
  groupBy: requireElement<HTMLSelectElement>("source-whitelist-group"),
  results: requireElement<HTMLElement>("source-whitelist-results"),
});

const localMapResult = validateMap(bundledMapFixture);
if (!localMapResult.valid || localMapResult.value === undefined) {
  throw new Error("The bundled demo map does not satisfy the shared contract.");
}

const demoPositionResult = validateCalibratedPosition(
  bundledCalibratedPosition,
);
if (!demoPositionResult.valid || demoPositionResult.value === undefined) {
  throw new Error(
    "The bundled demo calibrated position does not satisfy the shared contract.",
  );
}
const demoCalibratedPosition: CalibratedMapPosition = demoPositionResult.value;

let activeMap: NavigationMap = localMapResult.value;

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Required element #${id} was not found.`);
  }
  return element as T;
}

function setApiStatus(message: string, state: "ok" | "fixture" | "error"): void {
  apiStatus.textContent = message;
  dataStatus?.setAttribute("data-state", state);
}

function createConversationId(): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (typeof randomUuid === "function") {
    return `web-${randomUuid.call(globalThis.crypto).toLowerCase().slice(0, 12)}`;
  }
  return `web-${Math.random().toString(36).slice(2, 14).padEnd(12, "0")}`;
}

// One conversation per page load keeps multi-turn assistant context stable.
const conversationId = createConversationId();

// Reported by /health; drives the status badge wording without naming providers.
let backendMode: "mock" | "live" | undefined;

function connectedStatusText(): string {
  return backendMode === "live"
    ? "Live KSC knowledge assistant connected"
    : "Local API connected";
}

function createAssistant(navigation: NavigationService): AssistantService {
  return new AssistantService({
    navigation,
    conversationId,
    transport: (request, options) =>
      sendChatRequest(request, options?.signal),
  });
}

let navigationService = new NavigationService({
  map: activeMap,
  position: demoCalibratedPosition.mapPosition,
});
let assistantService = createAssistant(navigationService);
let unsubscribeNavigation = navigationService.subscribe(renderNavigation);

function rebuildServices(map: NavigationMap): void {
  unsubscribeNavigation();
  activeMap = map;
  navigationService = new NavigationService({
    map,
    position: demoCalibratedPosition.mapPosition,
  });
  assistantService = createAssistant(navigationService);
  unsubscribeNavigation = navigationService.subscribe(renderNavigation);
}

function renderMap(map: NavigationMap): void {
  activeMap = map;
  destinationCount.textContent = `${map.destinations.length} places`;
  destinationList.replaceChildren(
    ...map.destinations.map((destination) => createDestinationCard(destination)),
  );

  const source = map.sources[0];
  mapProvenance.replaceChildren();
  if (source !== undefined) {
    const geometry = document.createElement("span");
    geometry.textContent =
      map.geometryStatus === "illustrative"
        ? "Illustrative geometry"
        : "Measured geometry";
    const sourceLabel = document.createElement("span");
    sourceLabel.textContent = source.label;
    const timestamp = document.createElement("time");
    const updatedAt = source.updatedAt ?? source.retrievedAt;
    if (updatedAt !== null) {
      timestamp.dateTime = updatedAt;
    }
    timestamp.textContent = `Updated ${formatTimestamp(updatedAt)}`;
    mapProvenance.append(geometry, sourceLabel, timestamp);
  }
}

function createDestinationCard(destination: Destination): HTMLElement {
  const article = document.createElement("article");
  article.className = "destination-card";

  const top = document.createElement("div");
  top.className = "destination-card__top";

  const category = document.createElement("span");
  category.className = "category";
  category.textContent = destination.category.replace("-", " ");

  const synthetic = document.createElement("span");
  synthetic.className = "synthetic-label";
  synthetic.textContent = "Fixture";

  const name = document.createElement("h3");
  name.textContent = destination.name;

  const alias = document.createElement("p");
  alias.textContent = destination.aliases[0] ?? destination.id;

  const ask = document.createElement("button");
  ask.type = "button";
  ask.className = "text-button";
  ask.textContent = "Ask";
  ask.setAttribute("aria-label", `Ask about ${destination.name}`);
  ask.addEventListener("click", () => {
    messageInput.value = `Take me to the ${destination.name}`;
    messageInput.focus();
  });

  top.append(category, synthetic);
  article.append(top, name, alias, ask);
  return article;
}

function setLoading(isLoading: boolean): void {
  submitButton.disabled = isLoading;
  voiceButton.disabled = isLoading;
  submitButton.toggleAttribute("aria-busy", isLoading);
  messageInput.readOnly = isLoading;
  if (isLoading) {
    hideError();
    responsePanel.hidden = true;
    requestState.replaceChildren();
    const loading = document.createElement("span");
    loading.className = "loading-state";
    loading.textContent =
      backendMode === "live"
        ? "Waiting for the live API"
        : "Waiting for the mock API";
    requestState.append(loading);
  }
}

function showError(title: string, message: string): void {
  errorTitle.textContent = title;
  errorMessage.textContent = message;
  errorPanel.hidden = false;
  requestState.replaceChildren();
  const failed = document.createElement("span");
  failed.className = "request-state__failed";
  failed.textContent = "Request did not complete";
  requestState.append(failed);
}

function hideError(): void {
  errorPanel.hidden = true;
}

function renderResponse(
  response: ChatResponse,
  origin: "api" | "fixture",
  notice?: string,
  messageOverride?: string,
  actionResults?: NavigationActionResult[],
): void {
  responseOrigin.textContent =
    origin === "api"
      ? response.mode === "live"
        ? "Live API response"
        : "Mock API response"
      : "Bundled fixture fallback";
  responseMode.textContent = origin === "api" ? response.mode : "fixture";
  const message = messageOverride ?? response.message;
  responseMessage.textContent =
    notice === undefined ? message : `${notice} ${message}`;

  renderActionResults(response.actions, actionResults);

  responseSources.replaceChildren(
    ...response.sources.map((source) => createSourceItem(source)),
  );
  responsePanel.hidden = false;
  requestState.replaceChildren();
  const complete = document.createElement("span");
  complete.textContent =
    origin === "api"
      ? `Validated contract response received at ${new Date().toLocaleTimeString()}`
      : "Backend unavailable; static contract fixture displayed";
  requestState.append(complete);
}

function renderActionResults(
  actions: NavigationAction[],
  results?: NavigationActionResult[],
): void {
  responseAction.replaceChildren();
  if (actions.length === 0) {
    const noAction = document.createElement("p");
    noAction.className = "no-action";
    noAction.textContent = "No navigation action was returned.";
    responseAction.append(noAction);
    return;
  }

  actions.forEach((action, index) => {
    const result = results?.[index];
    if (result === undefined) {
      const destinationIssue = validateActionDestination(action, activeMap);
      if (destinationIssue !== undefined) {
        const invalid = document.createElement("p");
        invalid.className = "action-invalid";
        invalid.textContent = destinationIssue;
        responseAction.append(invalid);
      } else {
        responseAction.append(createActionView(action));
      }
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.className = "action-view";
    const type = document.createElement("code");
    type.textContent = action.type;
    wrapper.append(type);
    if (action.type === "START_NAVIGATION") {
      const destination = document.createElement("span");
      destination.textContent = `destinationId: ${action.destinationId}`;
      wrapper.append(destination);
    }
    const note = document.createElement("p");
    if (result.ok) {
      note.textContent =
        result.kind === "cancel"
          ? "Applied by the shared navigation core: route cancelled."
          : "Applied by the shared navigation core: active route replaced.";
    } else {
      wrapper.className = "action-view action-invalid";
      note.textContent = `Rejected ${result.code}: ${result.message}`;
    }
    wrapper.append(note);
    responseAction.append(wrapper);
  });
}

function validateActionDestination(
  action: NavigationAction,
  map: NavigationMap,
): string | undefined {
  if (action.type === "STOP_NAVIGATION") {
    return undefined;
  }
  if (map.destinations.some((destination) => destination.id === action.destinationId)) {
    return undefined;
  }
  return `Rejected action: destination "${action.destinationId}" is not present in the active map.`;
}

function createActionView(action: NavigationAction): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "action-view";

  const type = document.createElement("code");
  type.textContent = action.type;
  wrapper.append(type);

  if (action.type === "START_NAVIGATION") {
    const destination = document.createElement("span");
    destination.textContent = `destinationId: ${action.destinationId}`;
    wrapper.append(destination);
  }

  const note = document.createElement("p");
  note.textContent =
    "Returned for client validation only. No route has started in this page.";
  wrapper.append(note);
  return wrapper;
}

function createSourceItem(source: SourceMetadata): HTMLLIElement {
  const item = document.createElement("li");
  const label = document.createElement("strong");
  label.textContent = source.label;

  const badges = document.createElement("span");
  badges.className = "source-meta";
  badges.textContent = source.synthetic ? "Synthetic" : source.type;
  if (source.retrievalStatus !== undefined) {
    const retrievalStatus = document.createElement("span");
    retrievalStatus.className = "source-meta source-meta--status";
    retrievalStatus.textContent = source.retrievalStatus.replace("-", " ");
    badges.append(" ", retrievalStatus);
  }

  const sourceDate = selectSourceDate(source);
  const updated = document.createElement("time");
  if (sourceDate.value !== undefined && sourceDate.value !== null) {
    updated.dateTime = sourceDate.value;
  }
  updated.textContent =
    sourceDate.value === null
      ? "Date unknown"
      : `${sourceDate.label} ${formatTimestamp(sourceDate.value)}`;

  item.append(label, badges, updated);
  if (source.url !== undefined) {
    const link = document.createElement("a");
    link.href = source.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "Source link";
    item.append(link);
  }
  return item;
}

function selectSourceDate(source: SourceMetadata): {
  label: string;
  value: string | null | undefined;
} {
  if (source.updatedAt !== null && source.updatedAt !== undefined) {
    return { label: "Updated", value: source.updatedAt };
  }
  if (source.publishedDate !== undefined) {
    return { label: "Published", value: source.publishedDate };
  }
  if (source.retrievedAt !== null && source.retrievedAt !== undefined) {
    return { label: "Retrieved", value: source.retrievedAt };
  }
  if (source.checkedDate !== undefined) {
    return { label: "Checked", value: source.checkedDate };
  }
  return { label: "Date", value: null };
}

function formatTimestamp(value: string | null | undefined): string {
  if (value === undefined || value === null || value.trim().length === 0) {
    return "Date unknown";
  }
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) {
    return "Date unknown";
  }
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function renderNavigation(state: NavigationState): void {
  navigationStatus.textContent = state.status;
  cancelRouteButton.disabled = state.route === null && state.destination === null;
  navigationBody.replaceChildren();

  if (state.position !== null) {
    appendNavigationRow(
      "Position",
      `${state.position.x.toFixed(1)}, ${state.position.z.toFixed(1)} m (labelled demo position)`,
    );
  } else {
    appendNavigationRow(
      "Position",
      "No calibrated position. A position source is required to build a route.",
    );
  }

  if (state.destination !== null) {
    appendNavigationRow(
      "Target",
      `${state.destination.name} (${state.destination.id})`,
    );
  }

  if (state.route !== null) {
    appendNavigationRow(
      "Route",
      `${state.route.estimatedDistanceMeters} m, about ${state.route.estimatedDurationSeconds} s, ${state.route.segments.length} segments`,
    );
  }

  if (state.synthetic) {
    appendNavigationRow(
      "Data",
      "Synthetic demo graph; not a physically verified terminal route.",
    );
  }

  if (state.lastError !== undefined) {
    const error = document.createElement("p");
    error.className = "navigation-error";
    error.textContent = `${state.lastError.code}: ${state.lastError.message}`;
    navigationBody.append(error);
  }

  if (
    state.destination === null &&
    state.route === null &&
    state.lastError === undefined
  ) {
    appendNavigationRow("Session", "No active route in this browser session.");
  }
}

function appendNavigationRow(label: string, value: string): void {
  const row = document.createElement("p");
  const strong = document.createElement("strong");
  strong.textContent = `${label}: `;
  row.append(strong, document.createTextNode(value));
  navigationBody.append(row);
}

async function initialize(): Promise<void> {
  renderMap(activeMap);
  setApiStatus("Loading map from local API", "fixture");

  try {
    const health = await getHealth();
    backendMode = health.mode;
    const remoteMap = await getMap();
    rebuildServices(remoteMap);
    renderMap(remoteMap);
    setApiStatus(connectedStatusText(), "ok");
  } catch {
    setApiStatus("API offline; showing bundled fixtures", "error");
  }
}

let requestInFlight = false;

async function submitMessage(message: string): Promise<void> {
  if (message.length === 0) {
    showError("Message required", "Enter a question or destination request.");
    messageInput.focus();
    return;
  }
  if (requestInFlight) {
    return;
  }

  requestInFlight = true;
  setLoading(true);
  try {
    const turn: AssistantTurn = await assistantService.sendMessage(message, {
      calibratedPosition: demoCalibratedPosition,
    });
    if (turn.stale) {
      return;
    }
    renderResponse(
      turn.response,
      "api",
      undefined,
      turn.message,
      turn.actionResults,
    );
    setApiStatus(connectedStatusText(), "ok");
  } catch (error) {
    if (error instanceof ApiClientError && error.kind === "network") {
      const fallback = validateChatResponse(bundledChatFixture);
      if (fallback.valid && fallback.value !== undefined) {
        renderResponse(
          fallback.value,
          "fixture",
          "The backend is unreachable. This static fixture simulates contract shape, not an answer to your message.",
        );
        setApiStatus("API offline; bundled fixture used", "error");
      } else {
        showError("Fixture validation failed", "The bundled response is invalid.");
      }
    } else if (error instanceof ApiClientError) {
      showError("Assistant request failed", error.message);
    } else {
      showError("Assistant request failed", "An unexpected client error occurred.");
    }
  } finally {
    requestInFlight = false;
    setLoading(false);
    messageInput.readOnly = false;
  }
}

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void submitMessage(messageInput.value.trim());
});

document.querySelectorAll<HTMLButtonElement>("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => {
    messageInput.value = button.dataset.prompt ?? "";
    messageInput.focus();
  });
});

const voiceButton = requireElement<HTMLButtonElement>("voice-button");
const voiceStatus = requireElement<HTMLElement>("voice-status");
const voice = new WebVoiceInput({
  onState: (state) => {
    const recording = state === "recording";
    voiceButton.classList.toggle("is-recording", recording);
    voiceButton.setAttribute("aria-pressed", String(recording));
    voiceButton.setAttribute("aria-label", recording ? "Stop recording and send" : "Record a voice question");
    voiceButton.title = recording ? "Stop recording and send" : "Record a voice question";
    voiceButton.disabled = state === "requesting" || state === "transcribing";
    messageInput.disabled = state !== "idle";
    submitButton.disabled = state !== "idle";
    if (state === "recording") voiceStatus.textContent = "Listening… Click the microphone again to send.";
    if (state === "requesting") voiceStatus.textContent = "Allow microphone access in your browser.";
    if (state === "transcribing") voiceStatus.textContent = "Recognizing speech…";
  },
  onTranscript: (text) => {
    messageInput.value = text;
    voiceStatus.textContent = `You said: ${text}`;
    void submitMessage(text);
  },
  onError: (message) => { voiceStatus.textContent = message; },
});
voiceButton.addEventListener("click", () => {
  if (voice.state === "recording") voice.stop();
  else void voice.start();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && voice.state !== "idle") {
    voice.cancel();
    voiceStatus.textContent = "Recording cancelled.";
  }
});
window.addEventListener("pagehide", () => {
  voice.cancel();
  assistantService.cancelPending();
});

cancelRouteButton.addEventListener("click", () => {
  assistantService.cancelPending();
  navigationService.cancelRoute();
  requestState.replaceChildren();
  const cancelled = document.createElement("span");
  cancelled.textContent = "Route cancelled in the shared navigation core.";
  requestState.append(cancelled);
});

void initialize();
