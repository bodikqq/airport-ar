import {
  validateChatResponse,
  validateMap,
} from "@aerolens/shared";
import type {
  ChatResponse,
  Destination,
  NavigationAction,
  NavigationMap,
  SourceMetadata,
} from "@aerolens/shared";
import bundledChatFixture from "@aerolens/shared/fixtures/v1/demo-chat-response.json";
import bundledMapFixture from "@aerolens/shared/fixtures/v1/demo-map.json";

import { ApiClientError, getHealth, getMap, sendChat } from "./api/client";
import "./styles.css";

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

const localMapResult = validateMap(bundledMapFixture);
if (!localMapResult.valid || localMapResult.value === undefined) {
  throw new Error("The bundled demo map does not satisfy the shared contract.");
}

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
    ? "Local API connected (live mode)"
    : "Local API connected";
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
    timestamp.dateTime = source.updatedAt;
    timestamp.textContent = `Updated ${formatTimestamp(source.updatedAt)}`;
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
): void {
  responseOrigin.textContent =
    origin === "api"
      ? response.mode === "live"
        ? "Live API response"
        : "Mock API response"
      : "Bundled fixture fallback";
  responseMode.textContent = origin === "api" ? response.mode : "fixture";
  responseMessage.textContent =
    notice === undefined ? response.message : `${notice} ${response.message}`;

  responseAction.replaceChildren();
  if (response.actions.length === 0) {
    const noAction = document.createElement("p");
    noAction.className = "no-action";
    noAction.textContent = "No navigation action was returned.";
    responseAction.append(noAction);
  } else {
    const action = response.actions[0];
    const destinationIssue = validateActionDestination(action, activeMap);
    if (destinationIssue !== undefined) {
      const invalid = document.createElement("p");
      invalid.className = "action-invalid";
      invalid.textContent = destinationIssue;
      responseAction.append(invalid);
    } else {
      responseAction.append(createActionView(action));
    }
  }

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

  const updated = document.createElement("time");
  updated.dateTime = source.updatedAt;
  updated.textContent = `Updated ${formatTimestamp(source.updatedAt)}`;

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

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) {
    return value;
  }
  return date.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

async function initialize(): Promise<void> {
  renderMap(activeMap);
  setApiStatus("Loading map from local API", "fixture");

  try {
    const health = await getHealth();
    backendMode = health.mode;
    const remoteMap = await getMap();
    renderMap(remoteMap);
    setApiStatus(connectedStatusText(), "ok");
  } catch {
    setApiStatus("API offline; showing bundled fixtures", "error");
  }
}

chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = messageInput.value.trim();
  if (message.length === 0) {
    showError("Message required", "Enter a question or destination request.");
    messageInput.focus();
    return;
  }

  setLoading(true);
  try {
    const response = await sendChat(message, undefined, { conversationId });
    renderResponse(response, "api");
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
    setLoading(false);
    messageInput.readOnly = false;
  }
});

document.querySelectorAll<HTMLButtonElement>("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => {
    messageInput.value = button.dataset.prompt ?? "";
    messageInput.focus();
  });
});

void initialize();
