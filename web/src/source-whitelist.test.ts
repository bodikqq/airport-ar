import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SourceWhitelistResponse } from "@aerolens/shared";

import { ApiClientError, getSourceWhitelist } from "./api/client";
import {
  filterWhitelistSources,
  groupWhitelistSources,
  initSourceWhitelist,
  type SourceWhitelistElements,
} from "./source-whitelist";

vi.mock("./api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/client")>();
  return { ...actual, getSourceWhitelist: vi.fn() };
});

const mockedGetSourceWhitelist = vi.mocked(getSourceWhitelist);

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
};

type Listener = (event?: { target?: unknown }) => void;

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
}

class FakeElement extends FakeNode {
  private readonly listeners = new Map<string, Listener[]>();
  value = "";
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
      listener({ target: this });
    }
  }

  click(): void {
    this.dispatch("click");
  }

  focus(): void {
    this.focused = true;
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

function makeElements() {
  const documentRef = new FakeDocument();
  const dialog = documentRef.createElement("dialog");
  const openButton = documentRef.createElement("button");
  const closeButton = documentRef.createElement("button");
  const status = documentRef.createElement("div");
  const counts = documentRef.createElement("div");
  const filter = documentRef.createElement("input");
  const groupBy = documentRef.createElement("select");
  const results = documentRef.createElement("div");
  groupBy.value = "publisher";

  const elements = {
    dialog,
    openButton,
    closeButton,
    status,
    counts,
    filter,
    groupBy,
    results,
  } as unknown as SourceWhitelistElements;

  return {
    documentRef: documentRef as unknown as Document,
    elements,
    dialog,
    openButton,
    closeButton,
    counts,
    filter,
    groupBy,
    results,
  };
}

beforeEach(() => {
  mockedGetSourceWhitelist.mockReset();
});

describe("source whitelist filtering", () => {
  it("filters by title, publisher, and id", () => {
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
    expect(filterWhitelistSources(whitelist.sources, "missing")).toEqual([]);
  });

  it("groups by publisher or source type", () => {
    expect(
      groupWhitelistSources(whitelist.sources, "publisher").map(
        (group) => group.label,
      ),
    ).toEqual(["Airport Košice", "European Commission"]);
    expect(
      groupWhitelistSources(whitelist.sources, "sourceType").map(
        (group) => group.label,
      ),
    ).toEqual([
      "official_legal_guidance",
      "official_operator_information",
    ]);
  });
});

describe("source whitelist dialog", () => {
  it("opens, renders counts, sources, and reveals live providers", async () => {
    mockedGetSourceWhitelist.mockResolvedValue(whitelist);
    const view = makeElements();
    const controller = initSourceWhitelist(
      view.elements,
      view.documentRef,
    );

    await controller.open();

    expect(view.dialog.open).toBe(true);
    expect(collectText(view.counts)).toContain("Total in registry");
    expect(collectText(view.counts)).toContain("3");
    expect(collectText(view.results)).toContain("Official airport homepage");
    expect(collectText(view.results)).toContain("Archived");
    expect(collectAttribute(view.results, "target")).toContain("_blank");
    expect(collectAttribute(view.results, "rel")).toContain(
      "noopener noreferrer",
    );
    expect(collectText(view.results)).toContain("Live data providers");
    expect(collectText(view.results)).toContain("Disabled");

    view.dialog.close();
    expect(view.openButton.focused).toBe(true);
  });

  it("filters the rendered list and regroup by source type", async () => {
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

    view.groupBy.value = "sourceType";
    view.groupBy.dispatch("change");
    expect(collectText(view.results)).toContain("official_legal_guidance");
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

    expect(collectText(view.results)).toContain("Source whitelist unavailable");
    expect(collectText(view.results)).toContain(
      "The local API is unavailable.",
    );
    expect(view.counts.children).toHaveLength(0);
    expect(view.dialog.open).toBe(true);
  });
});
