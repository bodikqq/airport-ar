import type {
  LiveDataProvider,
  RetrievalStatus,
  SourceWhitelistResponse,
  UserDocumentSummary,
  WhitelistSource,
} from "@aerolens/shared";

import {
  ApiClientError,
  addUserDocument,
  deleteUserDocument,
  getSourceWhitelist,
} from "./api/client";

export interface SourceWhitelistElements {
  dialog: HTMLDialogElement;
  openButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  addButton: HTMLButtonElement;
  status: HTMLElement;
  counts: HTMLElement;
  filter: HTMLInputElement;
  results: HTMLElement;
  userList: HTMLElement;
  userDisabled: HTMLElement;
  userForm: HTMLFormElement;
  userTitle: HTMLInputElement;
  userPublisher: HTMLInputElement;
  userUrl: HTMLInputElement;
  userFile: HTMLInputElement;
  userText: HTMLTextAreaElement;
  userConsent: HTMLInputElement;
  userSubmit: HTMLButtonElement;
  userStatus: HTMLElement;
  userError: HTMLElement;
  liveProviders: HTMLElement;
}

export interface SourceWhitelistController {
  open: () => Promise<void>;
}

export function filterWhitelistSources(
  sources: WhitelistSource[],
  query: string,
): WhitelistSource[] {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length === 0) {
    return sources;
  }
  return sources.filter((source) =>
    [
      source.title,
      source.publisher,
      source.id,
      source.retrievalStatus,
      source.language,
    ].some((value) => value.toLocaleLowerCase().includes(needle)),
  );
}

export function filterUserDocuments(
  documents: UserDocumentSummary[],
  query: string,
): UserDocumentSummary[] {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length === 0) {
    return documents;
  }
  return documents.filter((document) =>
    [document.title, document.publisher ?? "", document.language ?? ""].some(
      (value) => value.toLocaleLowerCase().includes(needle),
    ),
  );
}

export function renderWhitelistSummary(
  container: HTMLElement,
  data: SourceWhitelistResponse,
  documentRef: Document = document,
): void {
  const rows: Array<[string, number]> = [
    ["Verified", data.sources.length],
    [
      "Partial",
      data.sources.filter((source) => source.retrievalStatus === "partial")
        .length,
    ],
    [
      "Unavailable",
      data.sources.filter((source) => source.retrievalStatus === "unavailable")
        .length,
    ],
    ["Added by you", data.userAddedDocuments.length],
  ];
  container.replaceChildren(
    ...rows.map(([label, value]) => {
      const item = documentRef.createElement("span");
      item.className = "whitelist-count";
      const strong = documentRef.createElement("strong");
      strong.textContent = String(value);
      item.append(strong, documentRef.createTextNode(` ${label}`));
      return item;
    }),
  );
}

export function renderVerifiedSources(
  container: HTMLElement,
  sources: WhitelistSource[],
  query: string,
  documentRef: Document = document,
): void {
  const filtered = filterWhitelistSources(sources, query).sort(
    (left, right) =>
      left.publisher.localeCompare(right.publisher) ||
      left.title.localeCompare(right.title),
  );
  if (filtered.length === 0) {
    container.replaceChildren(
      createEmptyState(
        "No verified sources match this filter.",
        documentRef,
      ),
    );
    return;
  }
  const list = documentRef.createElement("ul");
  list.className = "whitelist-source-list";
  list.append(
    ...filtered.map((source) =>
      createWhitelistSourceItem(source, documentRef),
    ),
  );
  container.replaceChildren(list);
}

export function renderUserDocuments(
  container: HTMLElement,
  documents: UserDocumentSummary[],
  query: string,
  documentRef: Document = document,
  onDelete?: (document: UserDocumentSummary) => void,
): void {
  const filtered = filterUserDocuments(documents, query);
  if (filtered.length === 0) {
    container.replaceChildren(
      createEmptyState(
        query.trim()
          ? "No documents added by you match this filter."
          : "No documents added by you yet.",
        documentRef,
      ),
    );
    return;
  }
  const list = documentRef.createElement("ul");
  list.className = "whitelist-source-list";
  list.append(
    ...filtered.map((document) =>
      createUserDocumentItem(document, documentRef, onDelete),
    ),
  );
  container.replaceChildren(list);
}

export function renderWhitelistError(
  container: HTMLElement,
  message: string,
  documentRef: Document = document,
): void {
  const error = documentRef.createElement("div");
  error.className = "whitelist-error";
  error.setAttribute("role", "alert");
  const title = documentRef.createElement("strong");
  title.textContent = "Sources unavailable";
  const detail = documentRef.createElement("p");
  detail.textContent = message;
  error.append(title, detail);
  container.replaceChildren(error);
}

export function initSourceWhitelist(
  elements: SourceWhitelistElements,
  documentRef: Document = document,
): SourceWhitelistController {
  let data: SourceWhitelistResponse | undefined;
  let loading = false;

  const render = (): void => {
    if (data === undefined) {
      return;
    }
    renderWhitelistSummary(elements.counts, data, documentRef);
    renderVerifiedSources(
      elements.results,
      data.sources,
      elements.filter.value,
      documentRef,
    );
    renderUserDocuments(
      elements.userList,
      data.userAddedDocuments,
      elements.filter.value,
      documentRef,
      (document) => {
        void removeDocument(document);
      },
    );
    renderLiveProviders(elements.liveProviders, data.liveProviders, documentRef);
    if (!data.userDocuments.enabled) {
      elements.userForm.hidden = true;
    }
    elements.addButton.disabled = !data.userDocuments.enabled;
    elements.addButton.setAttribute(
      "aria-expanded",
      String(!elements.userForm.hidden),
    );
    elements.addButton.title = data.userDocuments.enabled
      ? "Add a document"
      : "Adding documents is disabled by the server";
    elements.userDisabled.hidden = data.userDocuments.enabled;
    elements.userDisabled.textContent = data.userDocuments.enabled
      ? ""
      : "Adding documents is disabled by the server. Set AEROLENS_ALLOW_USER_DOCS=1 and restart the API.";
    elements.userText.maxLength = data.userDocuments.maxChars;
    elements.userFile.accept = ".txt,.md,text/plain,text/markdown";
  };

  const setUserError = (message: string): void => {
    elements.userError.textContent = message;
    elements.userError.hidden = message.length === 0;
  };

  const setUserStatus = (message: string): void => {
    elements.userStatus.textContent = message;
  };

  const removeDocument = async (document: UserDocumentSummary): Promise<void> => {
    setUserError("");
    setUserStatus(`Removing “${document.title}”…`);
    try {
      const removed = await deleteUserDocument(document.id);
      if (data !== undefined) {
        data.userAddedDocuments = data.userAddedDocuments.filter(
          (candidate) => candidate.id !== removed.id,
        );
        render();
      }
      setUserStatus(`Removed “${removed.title}”.`);
    } catch (error) {
      setUserStatus("");
      setUserError(errorMessage(error, "The document could not be removed."));
    }
  };

  elements.filter.addEventListener("input", render);
  elements.closeButton.addEventListener("click", () => elements.dialog.close());
  elements.dialog.addEventListener("close", () => elements.openButton.focus());
  elements.addButton.addEventListener("click", () => {
    if (data === undefined || !data.userDocuments.enabled) {
      return;
    }
    const opening = elements.userForm.hidden;
    elements.userForm.hidden = !opening;
    elements.addButton.setAttribute("aria-expanded", String(opening));
    if (opening) {
      elements.userTitle.focus();
    }
  });

  elements.userFile.addEventListener("change", () => {
    const file = elements.userFile.files?.[0];
    if (file === undefined) {
      return;
    }
    setUserError("");
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const text = typeof reader.result === "string" ? reader.result : "";
      if (text.length > elements.userText.maxLength) {
        setUserError(
          `The file is too large. The limit is ${elements.userText.maxLength.toLocaleString()} characters.`,
        );
        return;
      }
      elements.userText.value = text;
      if (elements.userTitle.value.trim().length === 0) {
        elements.userTitle.value = file.name.replace(/\.(txt|md)$/i, "");
      }
      setUserStatus(`Loaded ${file.name}.`);
    });
    reader.addEventListener("error", () => {
      setUserError("The file could not be read. Try pasting the text instead.");
    });
    reader.readAsText(file);
  });

  elements.userForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitDocument();
  });

  const submitDocument = async (): Promise<void> => {
    if (data === undefined) {
      return;
    }
    if (!data.userDocuments.enabled) {
      setUserError("Adding documents is disabled by the server.");
      return;
    }
    setUserError("");
    setUserStatus("");
    if (elements.userTitle.value.trim().length === 0) {
      setUserError("A title is required.");
      elements.userTitle.focus();
      return;
    }
    if (elements.userText.value.trim().length === 0) {
      setUserError("Choose a .txt/.md file or paste the document text.");
      elements.userText.focus();
      return;
    }
    if (!elements.userConsent.checked) {
      setUserError("Confirm that you are allowed to use this document.");
      elements.userConsent.focus();
      return;
    }
    if (elements.userText.value.length > data.userDocuments.maxChars) {
      setUserError(
        `The document is too large. The limit is ${data.userDocuments.maxChars.toLocaleString()} characters.`,
      );
      return;
    }

    elements.userSubmit.disabled = true;
    elements.userSubmit.setAttribute("aria-busy", "true");
    setUserStatus("Indexing the document…");
    try {
      const summary = await addUserDocument({
        title: elements.userTitle.value.trim(),
        text: elements.userText.value,
        ...(elements.userPublisher.value.trim()
          ? { publisher: elements.userPublisher.value.trim() }
          : {}),
        ...(elements.userUrl.value.trim()
          ? { url: elements.userUrl.value.trim() }
          : {}),
      });
      data.userAddedDocuments = [...data.userAddedDocuments, summary];
      render();
      elements.userForm.reset();
      elements.userText.value = "";
      setUserStatus(`Indexed: ${summary.chunkCount} chunk${summary.chunkCount === 1 ? "" : "s"}.`);
    } catch (error) {
      setUserStatus("");
      setUserError(errorMessage(error, "The document could not be indexed."));
    } finally {
      elements.userSubmit.disabled = false;
      elements.userSubmit.removeAttribute("aria-busy");
    }
  };

  const open = async (): Promise<void> => {
    if (!elements.dialog.open) {
      elements.dialog.showModal();
    }
    if (data !== undefined || loading) {
      return;
    }
    loading = true;
    elements.status.hidden = false;
    elements.status.textContent = "Loading sources…";
    try {
      data = await getSourceWhitelist();
      elements.status.hidden = true;
      render();
    } catch (error) {
      elements.status.hidden = true;
      elements.counts.replaceChildren();
      elements.userList.replaceChildren();
      elements.liveProviders.replaceChildren();
      elements.userForm.hidden = true;
      elements.userDisabled.hidden = true;
      renderWhitelistError(
        elements.results,
        errorMessage(error, "The sources could not be loaded. Try again."),
        documentRef,
      );
    } finally {
      loading = false;
    }
  };

  elements.openButton.addEventListener("click", () => {
    void open();
  });

  return { open };
}

function createWhitelistSourceItem(
  source: WhitelistSource,
  documentRef: Document,
): HTMLLIElement {
  const item = documentRef.createElement("li");
  item.className = "whitelist-source";

  const header = documentRef.createElement("div");
  header.className = "whitelist-source__header";
  const title = documentRef.createElement("strong");
  title.textContent = source.title;
  header.append(title, createStatusBadge(source.retrievalStatus, documentRef));

  const meta = documentRef.createElement("p");
  meta.className = "whitelist-source__meta";
  meta.textContent = `${source.publisher} · ${source.language} · ${source.sourceType}`;

  const details = documentRef.createElement("div");
  details.className = "whitelist-source__details";
  const checked = documentRef.createElement("time");
  if (source.checkedDate !== null) {
    checked.setAttribute("datetime", source.checkedDate);
  }
  checked.textContent = `Checked ${source.checkedDate ?? "unknown"}`;
  details.append(checked);
  if (source.archived) {
    const archived = documentRef.createElement("span");
    archived.className = "archived-badge";
    archived.textContent = "Archived";
    details.append(archived);
  }

  const link = documentRef.createElement("a");
  link.setAttribute("href", source.url);
  link.setAttribute("target", "_blank");
  link.setAttribute("rel", "noopener noreferrer");
  link.textContent = "Open source";

  item.append(header, meta, details, link);
  return item;
}

function createUserDocumentItem(
  document: UserDocumentSummary,
  documentRef: Document,
  onDelete?: (document: UserDocumentSummary) => void,
): HTMLLIElement {
  const item = documentRef.createElement("li");
  item.className = "whitelist-source whitelist-source--user";

  const header = documentRef.createElement("div");
  header.className = "whitelist-source__header";
  const title = documentRef.createElement("strong");
  title.textContent = document.title;
  const unverified = documentRef.createElement("span");
  unverified.className = "status-badge status-badge--unverified";
  unverified.textContent = "Unverified";
  header.append(title, unverified);

  const meta = documentRef.createElement("p");
  meta.className = "whitelist-source__meta";
  meta.textContent = [
    document.publisher ?? "Added by you",
    document.language ?? "language not set",
    `${document.chunkCount} chunk${document.chunkCount === 1 ? "" : "s"}`,
  ].join(" · ");

  const details = documentRef.createElement("div");
  details.className = "whitelist-source__details";
  const added = documentRef.createElement("time");
  added.setAttribute("datetime", document.addedAt);
  added.textContent = `Added ${document.addedAt.slice(0, 10)}`;
  details.append(added);

  const note = documentRef.createElement("p");
  note.className = "whitelist-source__note";
  note.textContent = "Not verified by the project.";

  const actions = documentRef.createElement("div");
  actions.className = "whitelist-source__actions";
  if (document.url !== null) {
    const link = documentRef.createElement("a");
    link.setAttribute("href", document.url);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    link.textContent = "Open link";
    actions.append(link);
  }
  if (onDelete !== undefined) {
    const remove = documentRef.createElement("button");
    remove.className = "text-button text-button--danger";
    remove.type = "button";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${document.title}`);
    remove.addEventListener("click", () => onDelete(document));
    actions.append(remove);
  }

  item.append(header, meta, details, note, actions);
  return item;
}

function createStatusBadge(
  status: RetrievalStatus,
  documentRef: Document,
): HTMLSpanElement {
  const badge = documentRef.createElement("span");
  badge.className = `status-badge status-badge--${status}`;
  badge.textContent = status.charAt(0).toUpperCase() + status.slice(1);
  return badge;
}

function createEmptyState(
  text: string,
  documentRef: Document,
): HTMLParagraphElement {
  const empty = documentRef.createElement("p");
  empty.className = "whitelist-empty";
  empty.textContent = text;
  return empty;
}

function renderLiveProviders(
  container: HTMLElement,
  providers: LiveDataProvider[],
  documentRef: Document,
): void {
  const section = documentRef.createElement("section");
  section.className = "whitelist-group whitelist-group--live";
  const heading = documentRef.createElement("h3");
  heading.textContent = "Live data providers";
  const note = documentRef.createElement("p");
  note.className = "whitelist-live-note";
  note.textContent =
    "These are separate from the static corpus and may be disabled or stale.";
  const list = documentRef.createElement("ul");
  list.className = "whitelist-provider-list";

  for (const provider of providers) {
    const item = documentRef.createElement("li");
    item.className = "whitelist-provider";
    const header = documentRef.createElement("div");
    header.className = "whitelist-source__header";
    const name = documentRef.createElement("strong");
    name.textContent = provider.name;
    const state = documentRef.createElement("span");
    state.className = provider.enabled
      ? "status-badge status-badge--full"
      : "status-badge status-badge--unavailable";
    state.textContent = provider.enabled ? "Enabled" : "Disabled";
    header.append(name, state);

    const noteText = documentRef.createElement("p");
    noteText.className = "whitelist-source__meta";
    noteText.textContent = provider.freeTierNote;
    const lastFetch = documentRef.createElement("time");
    if (provider.lastSuccessfulFetchAt !== null) {
      lastFetch.setAttribute("datetime", provider.lastSuccessfulFetchAt);
    }
    lastFetch.textContent = `Last successful fetch: ${
      provider.lastSuccessfulFetchAt ?? "never"
    }`;
    const link = documentRef.createElement("a");
    link.setAttribute("href", provider.url);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    link.textContent = "Provider site";
    item.append(header, noteText, lastFetch, link);
    list.append(item);
  }

  section.append(heading, note, list);
  container.replaceChildren(section);
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiClientError ? error.message : fallback;
}
