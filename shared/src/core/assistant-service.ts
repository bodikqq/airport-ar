import type {
  CalibratedMapPosition,
  ChatRequest,
  ChatResponse,
  NavigationAction,
  SourceMetadata,
} from "../types.js";
import { CONTRACT_VERSION } from "../types.js";
import {
  NavigationService,
  type NavigationActionResult,
  type NavigationErrorCode,
  type NavigationState,
} from "./navigation-service.js";
import { detectLanguage, type SupportedLanguage } from "./text.js";

export interface ChatTransportOptions {
  signal?: AbortSignal;
}

export type ChatTransport = (
  request: ChatRequest,
  options?: ChatTransportOptions,
) => Promise<ChatResponse>;

export interface AssistantServiceOptions {
  transport: ChatTransport;
  navigation: NavigationService;
  conversationId?: string;
  now?: () => Date;
}

export interface SendMessageOptions {
  calibratedPosition?: CalibratedMapPosition;
}

export interface AssistantTurn {
  response: ChatResponse;
  message: string;
  sources: SourceMetadata[];
  actions: NavigationAction[];
  actionResults: NavigationActionResult[];
  navigation: NavigationState;
  language: SupportedLanguage;
  applied: boolean;
  stale: boolean;
}

function createConversationId(): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (typeof randomUuid === "function") {
    return `core-${randomUuid.call(globalThis.crypto).toLowerCase().slice(0, 12)}`;
  }
  return `core-${Math.random().toString(36).slice(2, 14).padEnd(12, "0")}`;
}

function previousRouteNote(
  language: SupportedLanguage,
  result: NavigationActionResult,
): string {
  if (result.ok || result.state.route === null) {
    return "";
  }
  return language === "sk"
    ? " Predchádzajúca trasa zostáva nezmenená."
    : " The previous route is unchanged.";
}

export function navigationErrorMessage(
  code: NavigationErrorCode,
  language: SupportedLanguage,
  result: NavigationActionResult,
): string {
  const note = previousRouteNote(language, result);
  const messages: Record<SupportedLanguage, Record<NavigationErrorCode, string>> = {
    en: {
      POSITION_REQUIRED:
        "A current calibrated position is required to build a route. Connect headset or demo tracking first.",
      INVALID_POSITION:
        "The current calibrated position is not usable for routing. Refresh the position source first.",
      DESTINATION_NOT_FOUND:
        "That destination is not in the active navigation data.",
      DESTINATION_NODE_NOT_FOUND:
        "That destination has no walkable graph node.",
      NO_PATH: "No open walkable path reaches that destination from here.",
      ALREADY_AT_DESTINATION: "You are already at that destination.",
      MAP_UNAVAILABLE: "The active navigation map is unavailable.",
      INVALID_ACTION:
        "The assistant returned an unsupported navigation command, so nothing was executed.",
      NO_ACTIVE_DESTINATION: "There is no active destination to recalculate.",
    },
    sk: {
      POSITION_REQUIRED:
        "Na vytvorenie trasy je potrebná aktuálna kalibrovaná poloha. Najprv pripojte sledovanie polohy.",
      INVALID_POSITION:
        "Aktuálna kalibrovaná poloha sa nedá použiť na výpočet trasy. Obnovte zdroj polohy.",
      DESTINATION_NOT_FOUND:
        "Tento cieľ nie je v aktívnych navigačných dátach.",
      DESTINATION_NODE_NOT_FOUND:
        "Tento cieľ nemá uzol v navigačnom grafe.",
      NO_PATH: "Z tejto polohy nevedie otvorená trasa k tomuto cieľu.",
      ALREADY_AT_DESTINATION: "Na tomto cieli už ste.",
      MAP_UNAVAILABLE: "Aktívna navigačná mapa nie je dostupná.",
      INVALID_ACTION:
        "Asistent vrátil nepodporovaný navigačný príkaz, preto sa nič nevykonalo.",
      NO_ACTIVE_DESTINATION: "Neexistuje aktívny cieľ na prepočítanie trasy.",
    },
  };
  return `${messages[language][code]}${note}`;
}

export class AssistantService {
  private readonly transport: ChatTransport;
  private readonly navigation: NavigationService;
  private readonly conversationId: string;
  private readonly now: () => Date;
  private generation = 0;
  private controller: AbortController | undefined;

  constructor(options: AssistantServiceOptions) {
    this.transport = options.transport;
    this.navigation = options.navigation;
    this.conversationId = options.conversationId ?? createConversationId();
    this.now = options.now ?? (() => new Date());
  }

  getConversationId(): string {
    return this.conversationId;
  }

  getNavigationState(): NavigationState {
    return this.navigation.getState();
  }

  subscribeToNavigation(
    listener: (state: NavigationState) => void,
  ): () => void {
    return this.navigation.subscribe(listener);
  }

  cancelPending(): void {
    this.generation += 1;
    this.controller?.abort();
    this.controller = undefined;
  }

  async sendVoiceTranscript(
    transcript: string,
    options?: SendMessageOptions,
  ): Promise<AssistantTurn> {
    // Text and recognized speech deliberately take the same path.
    return this.sendMessage(transcript, options);
  }

  async sendMessage(
    message: string,
    options?: SendMessageOptions,
  ): Promise<AssistantTurn> {
    const trimmed = message.trim();
    if (trimmed.length === 0) {
      throw new Error("A message is required.");
    }

    const language = detectLanguage(trimmed);
    const calibratedPosition = options?.calibratedPosition;
    if (calibratedPosition !== undefined) {
      const usable =
        calibratedPosition.validity.valid &&
        calibratedPosition.validity.trackingState === "tracked";
      this.navigation.setPosition(
        usable ? calibratedPosition.mapPosition : null,
      );
    }

    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const requestId = ++this.generation;

    const request: ChatRequest = {
      contractVersion: CONTRACT_VERSION,
      message: trimmed,
      context: { conversationId: this.conversationId },
      ...(calibratedPosition === undefined ? {} : { calibratedPosition }),
    };

    let response: ChatResponse;
    try {
      response = await this.transport(request, { signal: controller.signal });
    } finally {
      if (this.controller === controller) {
        this.controller = undefined;
      }
    }

    if (requestId !== this.generation) {
      return {
        response,
        message: response.message,
        sources: response.sources,
        actions: response.actions,
        actionResults: [],
        navigation: this.navigation.getState(),
        language,
        applied: false,
        stale: true,
      };
    }

    const actionResults: NavigationActionResult[] = [];
    for (const action of response.actions) {
      actionResults.push(this.navigation.applyAction(action));
    }

    const failure = actionResults.find((result) => !result.ok);
    const finalMessage =
      failure === undefined || failure.ok
        ? response.message
        : navigationErrorMessage(failure.code, language, failure);

    return {
      response,
      message: finalMessage,
      sources: response.sources,
      actions: response.actions,
      actionResults,
      navigation: this.navigation.getState(),
      language,
      applied: actionResults.length > 0 && failure === undefined,
      stale: false,
    };
  }
}
