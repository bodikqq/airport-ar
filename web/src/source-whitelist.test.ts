import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  SourceWhitelistResponse,
  UserDocumentSummary,
} from "@aerolens/shared";

import {
  ApiClientError,
  addUserDocument,
  deleteUserDocument,
  getSourceWhitelist,
} from "./api/client";
import {
  filterUserDocuments,
  filterWhitelistSources,
  initSourceWhitelist,
  type SourceWhitelistElements,
} from "./source-whitelist";

vi.mock("./api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/client")>();
  return {
    ...actual,
    getSourceWhitelist: vi.fn(),
    addUserDocument: vi.fn(),
    deleteUserDocument: vi.fn(),
  };
});

const mockedGetSourceWhitelist = vi.mocked(getSourceWhitelist);
const mockedAddUserDocument = vi.mocked(addUserDocument);
const mockedDeleteUserDocument = vi.mocked(deleteUserDocument);

const addedDocument: UserDocumentSummary = {
  id: "user-abc123def456",
  title: "My airport notes",
  publisher: "Passenger notes",
  url: "https://example.test/notes",
  language: "en",
  addedAt: "2026-11-29T09:00:00Z",
  chunkCount: 2,
  verified: false,
};

const whitelist: SourceWhitelistResponse = {
  contractVersion: "1.1.0",
  generatedAt: "2026-11-29T08:00:00Z",
  counts: {
    totalInRegistry: 3,
    approved: 2,
    excluded: 1,
    retrievalStatus: { full: 1, partial: 1, unavailable: 1 },
  },
  sources: [
    {
      id: "airport-home",
      publisher: "Airport Košice",
      title: "Official airport homepage",
      url: "https://www.airportkosice.sk/en",
      language: "en",
      sourceType: "official_operator_information",
      retrievalStatus: "partial",
      checkedDate: "2026-11-29",
      archived: false,
    },
    {
      id: "eu-citizen",
      publisher: "European Commission",
      title: "Travel documents for EU nationals",
      url: "https://european-union.europa.eu/",
      language: "en",
      sourceType: "official_legal_guidance",
      retrievalStatus: "full",
      checkedDate: "2026-11-29T00:18:57Z",
      archived: true,
    },
  ],
  liveProviders: [
    {
      id: "live-flight-disabled",
      name: "Live flight data",
      url: "https://www.airportkosice.sk/en/flights",
      freeTierNote: "No free KSC flight provider has been verified.",
      lastSuccessfulFetchAt: null,
      enabled: false,
    },
  ],
  userDocuments: {
    enabled: true,
    maxDocuments: 20,
    maxChars: 300000,
  },
  userAddedDocuments: [addedDocument],
};

type Listener = (event: {
  target?: unknown;
  preventDefault: () => void;
}) => void;

class FakeNode {
  readonly children: FakeNode[] = [];
  textContent = "";
  className = "";
  hidden = false;
  readonly attributes = new Map<string, string>();

  append(...nodes: Array<FakeNode | string>): void {
    for (const node of nodes) {
      if (typeof node === "string") {
        const text = new FakeNode();
        text.textContent = node;
        this.children.push(text);
      } else {
        this.children.push(node);
      }
    }
  }

  replaceChildren(...nodes: Array<FakeNode | string>): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

class FakeElement extends FakeNode {
  private readonly listeners = new Map<string, Listener[]>();
  value = "";
  type = "";
  checked = false;
  disabled = false;
  maxLength = 0;
  accept = "";
  files: Array<{ name: string }> | undefined;
  open = false;
  focused = false;

  constructor(readonly tagName: string) {
    super();
  }

  addEventListener(type: string, listener: Listener): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ target: this, preventDefault: () => undefined });
    }
  }

  click(): void {
    this.dispatch("click");
  }

  focus(): void {
    this.focused = true;
  }

  reset(): void {
    this.value = "";
    this.checked = false;
  }

  showModal(): void {
    this.open = true;
  }

  close(): void {
    if (!this.open) {
      return;
    }
    this.open = false;
    this.dispatch("close");
  }
}

class FakeDocument {
  createElement(tagName: string): FakeElement {
    return new FakeElement(tagName);
  }

  createTextNode(text: string): FakeNode {
    const node = new FakeNode();
    node.textContent = text;
    return node;
  }
}

function collectText(node: FakeNode): string {
  return [node.textContent, ...node.children.map(collectText)].join(" ");
}

function collectAttribute(node: FakeNode, name: string): string[] {
  const value = node.attributes.get(name);
  return [
    ...(value === undefined ? [] : [value]),
    ...node.children.flatMap((child) => collectAttribute(child, name)),
  ];
}

function collectNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(collectNodes)];
}

function makeElements() {
  const documentRef = new FakeDocument();
  const dialog = documentRef.createElement("dialog");
  const openButton = documentRef.createElement("button");
  const closeButton = documentRef.createElement("button");
  const addButton = documentRef.createElement("button");
  const status = documentRef.createElement("div");
  const counts = documentRef.createElement("div");
  const filter = documentRef.createElement("input");
  const results = documentRef.createElement("div");
  const userList = documentRef.createElement("div");
  const userDisabled = documentRef.createElement("p");
  const userForm = documentRef.createElement("form");
  userForm.hidden = true;
  const userTitle = documentRef.createElement("input");
  const userPublisher = documentRef.createElement("input");
  const userUrl = documentRef.createElement("input");
  const userFile = documentRef.createElement("input");
  const userText = documentRef.createElement("textarea");
  const userConsent = documentRef.createElement("input");
  const userSubmit = documentRef.createElement("button");
  const userStatus = documentRef.createElement("p");
  const userError = documentRef.createElement("p");
  const liveProviders = documentRef.createElement("div");

  const elements = {
    dialog,
    openButton,
    closeButton,
    addButton,
    status,
    counts,
    filter,
    results,
    userList,
    userDisabled,
    userForm,
    userTitle,
    userPublisher,
    userUrl,
    userFile,
    userText,
    userConsent,
    userSubmit,
    userStatus,
    userError,
    liveProviders,
  } as unknown as SourceWhitelistElements;

  return {
    documentRef: documentRef as unknown as Document,
    elements,
    dialog,
    openButton,
    closeButton,
    addButton,
    counts,
    filter,
    results,
    userList,
    userDisabled,
    userForm,
    userTitle,
    userPublisher,
    userUrl,
    userText,
    userConsent,
    userSubmit,
    userStatus,
    userError,
    liveProviders,
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mockedGetSourceWhitelist.mockReset();
  mockedAddUserDocument.mockReset();
  mockedDeleteUserDocument.mockReset();
});

describe("source whitelist filtering", () => {
  it("filters verified sources by title, publisher, id, and status", () => {
    expect(
      filterWhitelistSources(whitelist.sources, "commission").map(
        (source) => source.id,
      ),
    ).toEqual(["eu-citizen"]);
    expect(
      filterWhitelistSources(whitelist.sources, "homepage").map(
        (source) => source.id,
      ),
    ).toEqual(["airport-home"]);
    expect(
      filterWhitelistSources(whitelist.sources, "partial").map(
        (source) => source.id,
      ),
    ).toEqual(["airport-home"]);
    expect(filterWhitelistSources(whitelist.sources, "missing")).toEqual([]);
  });

  it("filters documents added by the user", () => {
    expect(filterUserDocuments([addedDocument], "airport")).toEqual([
      addedDocument,
    ]);
    expect(filterUserDocuments([addedDocument], "missing")).toEqual([]);
  });
});

describe("source whitelist dialog", () => {
  it("opens, renders counts, verified sources, user documents, and providers", async () => {
    mockedGetSourceWhitelist.mockResolvedValue(whitelist);
    const view = makeElements();
    const controller = initSourceWhitelist(
      view.elements,
      view.documentRef,
    );

    await controller.open();

    expect(view.dialog.open).toBe(true);
    expect(collectText(view.counts)).toContain("Verified");
    expect(collectText(view.counts)).toContain("Added by you");
    expect(collectText(view.results)).toContain("Official airport homepage");
    expect(collectText(view.results)).toContain("Archived");
    expect(collectAttribute(view.results, "target")).toContain("_blank");
    expect(collectAttribute(view.results, "rel")).toContain(
      "noopener noreferrer",
    );
    expect(collectText(view.userList)).toContain("My airport notes");
    expect(collectText(view.userList)).toContain("Unverified");
    expect(collectText(view.liveProviders)).toContain("Live data providers");
    expect(collectText(view.liveProviders)).toContain("Disabled");
    expect(view.userForm.hidden).toBe(true);
    expect(view.addButton.disabled).toBe(false);
    view.addButton.click();
    expect(view.userForm.hidden).toBe(false);
    expect(view.addButton.attributes.get("aria-expanded")).toBe("true");
    expect(view.userDisabled.hidden).toBe(true);

    view.dialog.close();
    expect(view.openButton.focused).toBe(true);
  });

  it("filters both sections", async () => {
    mockedGetSourceWhitelist.mockResolvedValue(whitelist);
    const view = makeElements();
    const controller = initSourceWhitelist(
      view.elements,
      view.documentRef,
    );
    await controller.open();

    view.filter.value = "eu-citizen";
    view.filter.dispatch("input");
    expect(collectText(view.results)).toContain(
      "Travel documents for EU nationals",
    );
    expect(collectText(view.results)).not.toContain("Official airport homepage");
    expect(collectText(view.userList)).toContain("No documents added by you");

    view.filter.value = "airport notes";
    view.filter.dispatch("input");
    expect(collectText(view.userList)).toContain("My airport notes");
  });

  it("hides the add form when the server disables user documents", async () => {
    mockedGetSourceWhitelist.mockResolvedValue({
      ...whitelist,
      userDocuments: { ...whitelist.userDocuments, enabled: false },
    });
    const view = makeElements();
    const controller = initSourceWhitelist(view.elements, view.documentRef);

    await controller.open();

    expect(view.userForm.hidden).toBe(true);
    expect(view.addButton.disabled).toBe(true);
    expect(view.userDisabled.hidden).toBe(false);
    expect(collectText(view.userDisabled)).toContain("disabled by the server");
  });

  it("adds a document and renders it immediately", async () => {
    mockedGetSourceWhitelist.mockResolvedValue(whitelist);
    mockedAddUserDocument.mockResolvedValue({
      ...addedDocument,
      id: "user-feedface1234",
      title: "Security notes",
    });
    const view = makeElements();
    const controller = initSourceWhitelist(view.elements, view.documentRef);
    await controller.open();
    view.addButton.click();

    view.userTitle.value = "Security notes";
    view.userText.value = "Security opens at 04:00.";
    view.userConsent.checked = true;
    view.userForm.dispatch("submit");
    await flush();

    expect(mockedAddUserDocument).toHaveBeenCalledWith({
      title: "Security notes",
      text: "Security opens at 04:00.",
    });
    expect(collectText(view.userList)).toContain("Security notes");
    expect(collectText(view.userStatus)).toContain("Indexed: 2 chunks");
    expect(view.userText.value).toBe("");
  });

  it("removes a user document", async () => {
    mockedGetSourceWhitelist.mockResolvedValue(whitelist);
    mockedDeleteUserDocument.mockResolvedValue(addedDocument);
    const view = makeElements();
    const controller = initSourceWhitelist(view.elements, view.documentRef);
    await controller.open();

    const removeButton = collectNodes(view.userList).find(
      (node) =>
        node.textContent === "Remove" &&
        typeof (node as FakeElement).click === "function",
    ) as FakeElement | undefined;
    expect(removeButton).toBeDefined();
    removeButton?.click();
    await flush();

    expect(mockedDeleteUserDocument).toHaveBeenCalledWith(addedDocument.id);
    expect(collectText(view.userList)).not.toContain("My airport notes");
    expect(collectText(view.userStatus)).toContain("Removed");
  });

  it("shows an error when the API is unreachable", async () => {
    mockedGetSourceWhitelist.mockRejectedValue(
      new ApiClientError("network", "The local API is unavailable."),
    );
    const view = makeElements();
    const controller = initSourceWhitelist(
      view.elements,
      view.documentRef,
    );

    await controller.open();

    expect(collectText(view.results)).toContain("Sources unavailable");
    expect(collectText(view.results)).toContain(
      "The local API is unavailable.",
    );
    expect(view.counts.children).toHaveLength(0);
    expect(view.userForm.hidden).toBe(true);
    expect(view.dialog.open).toBe(true);
  });
});
