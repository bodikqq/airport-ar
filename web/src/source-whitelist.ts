import type {
  LiveDataProvider,
  RetrievalStatus,
  SourceWhitelistResponse,
  WhitelistSource,
} from "@aerolens/shared";

import { ApiClientError, getSourceWhitelist } from "./api/client";

export type WhitelistGroupBy = "publisher" | "sourceType";

export interface SourceWhitelistElements {
  dialog: HTMLDialogElement;
  openButton: HTMLButtonElement;
  closeButton: HTMLButtonElement;
  status: HTMLElement;
  counts: HTMLElement;
  filter: HTMLInputElement;
  groupBy: HTMLSelectElement;
  results: HTMLElement;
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
    [source.title, source.publisher, source.id].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    ),
  );
}

export function groupWhitelistSources(
  sources: WhitelistSource[],
  groupBy: WhitelistGroupBy,
): Array<{ key: string; label: string; sources: WhitelistSource[] }> {
  const groups = new Map<string, WhitelistSource[]>();
  for (const source of sources) {
    const key = groupBy === "publisher" ? source.publisher : source.sourceType;
    const current = groups.get(key);
    if (current === undefined) {
      groups.set(key, [source]);
    } else {
      current.push(source);
    }
  }
  return [...groups.entries()]
    .map(([key, groupedSources]) => ({
      key,
      label: key,
      sources: groupedSources,
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function renderWhitelistSummary(
  container: HTMLElement,
  data: SourceWhitelistResponse,
  documentRef: Document = document,
): void {
  const rows = [
    ["Total in registry", data.counts.totalInRegistry],
    ["Approved", data.counts.approved],
    ["Excluded", data.counts.excluded],
    ["Full text", data.counts.retrievalStatus.full],
    ["Partial", data.counts.retrievalStatus.partial],
    ["Unavailable", data.counts.retrievalStatus.unavailable],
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

export function renderWhitelistGroups(
  container: HTMLElement,
  data: SourceWhitelistResponse,
  groupBy: WhitelistGroupBy,
  query: string,
  documentRef: Document = document,
): void {
  const filtered = filterWhitelistSources(data.sources, query);
  const groups = groupWhitelistSources(filtered, groupBy);
  const children: Node[] = [];

  if (groups.length === 0) {
    const empty = documentRef.createElement("p");
    empty.className = "whitelist-empty";
    empty.textContent = "No approved sources match this filter.";
    children.push(empty);
  } else {
    for (const group of groups) {
      const section = documentRef.createElement("section");
      section.className = "whitelist-group";
      const heading = documentRef.createElement("h3");
      const count = documentRef.createElement("span");
      count.className = "count-badge";
      count.textContent = String(group.sources.length);
      heading.append(documentRef.createTextNode(group.label), count);
      const list = documentRef.createElement("ul");
      list.className = "whitelist-source-list";
      list.append(
        ...group.sources.map((source) =>
          createWhitelistSourceItem(source, documentRef),
        ),
      );
      section.append(heading, list);
      children.push(section);
    }
  }

  container.replaceChildren(
    ...children,
    createLiveProvidersSection(data.liveProviders, documentRef),
  );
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
  title.textContent = "Source whitelist unavailable";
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
    renderWhitelistGroups(
      elements.results,
      data,
      elements.groupBy.value === "sourceType" ? "sourceType" : "publisher",
      elements.filter.value,
      documentRef,
    );
  };

  elements.filter.addEventListener("input", render);
  elements.groupBy.addEventListener("change", render);
  elements.closeButton.addEventListener("click", () => elements.dialog.close());
  elements.dialog.addEventListener("close", () => elements.openButton.focus());

  const open = async (): Promise<void> => {
    if (!elements.dialog.open) {
      elements.dialog.showModal();
    }
    if (data !== undefined || loading) {
      return;
    }
    loading = true;
    elements.status.hidden = false;
    elements.status.textContent = "Loading approved sources…";
    try {
      data = await getSourceWhitelist();
      elements.status.hidden = true;
      render();
    } catch (error) {
      const message =
        error instanceof ApiClientError
          ? error.message
          : "The source whitelist could not be loaded. Try again.";
      elements.status.hidden = true;
      elements.counts.replaceChildren();
      renderWhitelistError(elements.results, message, documentRef);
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

function createStatusBadge(
  status: RetrievalStatus,
  documentRef: Document,
): HTMLSpanElement {
  const badge = documentRef.createElement("span");
  badge.className = `status-badge status-badge--${status}`;
  badge.textContent = status;
  return badge;
}

function createLiveProvidersSection(
  providers: LiveDataProvider[],
  documentRef: Document,
): HTMLElement {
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
  return section;
}
