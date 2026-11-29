import type { Destination, NavigationMap } from "../types.js";
import { normalizeText } from "./text.js";

/**
 * EN/SK place vocabulary used to match a spoken or typed phrase to the
 * stable destination IDs of the active map. It does not add airport places.
 */
const SYNONYM_GROUPS: ReadonlyArray<readonly string[]> = [
  ["gate", "gates", "brána", "brány", "bráne", "bránu", "bránou"],
  [
    "restroom",
    "restrooms",
    "toilet",
    "toilets",
    "washroom",
    "washrooms",
    "bathroom",
    "bathrooms",
    "wc",
    "toaleta",
    "toalety",
    "záchod",
    "záchody",
  ],
  [
    "pharmacy",
    "pharmacies",
    "chemist",
    "drugstore",
    "lekáreň",
    "lekárne",
    "lekaren",
    "lekarne",
    "apteka",
  ],
  [
    "help desk",
    "helpdesk",
    "information",
    "information desk",
    "info",
    "informácie",
    "informacie",
    "pomoc",
    "servisná služba",
    "servisna sluzba",
  ],
  ["baggage", "luggage", "batožina", "batozina", "zavazadla"],
  [
    "security",
    "security check",
    "bezpečnostná kontrola",
    "bezpecnostna kontrola",
    "kontrola",
  ],
  ["cafe", "coffee", "kaviareň", "kaviaren", "káva", "kava"],
];

const GENERIC_CATEGORY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  gate: ["gate", "gates", "brána", "brány", "bráne", "bránu", "bránou"],
  pharmacy: [
    "pharmacy",
    "pharmacies",
    "chemist",
    "drugstore",
    "lekáreň",
    "lekárne",
    "lekaren",
    "lekarne",
  ],
  restroom: [
    "restroom",
    "restrooms",
    "toilet",
    "toilets",
    "washroom",
    "washrooms",
    "bathroom",
    "bathrooms",
    "wc",
    "toaleta",
    "toalety",
    "záchod",
    "záchody",
  ],
  "help-desk": [
    "help desk",
    "helpdesk",
    "information",
    "information desk",
    "info",
    "informácie",
    "informacie",
    "pomoc",
  ],
};

const SYNONYMS: ReadonlyArray<{ phrase: string; canonical: string }> =
  SYNONYM_GROUPS.flatMap(([canonical, ...variants]) =>
    [canonical, ...variants].map((variant) => ({
      phrase: normalizeText(variant),
      canonical: normalizeText(canonical),
    })),
  )
    .filter((entry) => entry.phrase.length > 0)
    .sort((a, b) => b.phrase.length - a.phrase.length);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function canonicalizePlaceText(value: string): string {
  let normalized = ` ${normalizeText(value)} `;
  for (const { phrase, canonical } of SYNONYMS) {
    if (phrase === canonical) {
      continue;
    }
    const pattern = new RegExp(` ${escapeRegExp(phrase)} `, "g");
    normalized = normalized.replace(pattern, ` ${canonical} `);
  }
  return normalized.trim().replace(/\s+/g, " ");
}

function phraseMatches(query: string, phrase: string): boolean {
  if (phrase.length === 0) {
    return false;
  }
  if (` ${query} `.includes(` ${phrase} `)) {
    return true;
  }
  // A partial query such as "gate" is intentionally ambiguous when more than
  // one destination matches, so the caller can ask for a clarification.
  const firstToken = query.split(" ")[0] ?? "";
  return (
    firstToken.length >= 3 &&
    ` ${phrase} `.includes(` ${query} `)
  );
}

const GENERIC_QUERY_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "to",
  "take",
  "me",
  "go",
  "walk",
  "guide",
  "navigate",
  "change",
  "set",
  "switch",
  "reroute",
  "my",
  "route",
  "destination",
  "please",
  "and",
  "where",
  "is",
  "are",
  "what",
  "which",
  "kde",
  "je",
  "su",
  "ktora",
  "aky",
  "aka",
  "k",
  "na",
  "do",
  "vezmi",
  "ma",
  "mi",
  "trasu",
  "zmen",
  "prepni",
  "naviguj",
  "preved",
  "prosim",
]);

function isBareCategoryQuery(query: string, phrase: string): boolean {
  const queryTokens = query
    .split(" ")
    .filter((token) => token.length > 0 && !GENERIC_QUERY_STOP_WORDS.has(token));
  const phraseTokens = phrase.split(" ").filter(Boolean);
  return (
    queryTokens.length === phraseTokens.length &&
    queryTokens.every((token, index) => token === phraseTokens[index])
  );
}

export type DestinationResolution =
  | { status: "unique"; destination: Destination }
  | { status: "ambiguous"; candidates: Destination[] }
  | { status: "none" };

export function findDestinationById(
  map: NavigationMap,
  destinationId: string,
): Destination | undefined {
  return map.destinations.find(
    (destination) => destination.id === destinationId,
  );
}

export function resolveDestination(
  map: NavigationMap,
  query: string,
): DestinationResolution {
  const canonicalQuery = canonicalizePlaceText(query);
  if (canonicalQuery.length === 0) {
    return { status: "none" };
  }

  const matched: Destination[] = [];
  const seen = new Set<string>();
  for (const destination of map.destinations) {
    const phrases = [destination.name, ...destination.aliases];
    const isMatch = phrases.some((phrase) =>
      phraseMatches(canonicalQuery, canonicalizePlaceText(phrase)),
    );
    if (isMatch && !seen.has(destination.id)) {
      seen.add(destination.id);
      matched.push(destination);
    }
  }

  if (matched.length === 0) {
    for (const destination of map.destinations) {
      const aliases =
        GENERIC_CATEGORY_ALIASES[destination.category] ?? [];
      const isMatch = aliases.some((alias) =>
        isBareCategoryQuery(
          canonicalQuery,
          canonicalizePlaceText(alias),
        ),
      );
      if (isMatch && !seen.has(destination.id)) {
        seen.add(destination.id);
        matched.push(destination);
      }
    }
  }

  if (matched.length === 1) {
    return { status: "unique", destination: matched[0] };
  }
  if (matched.length > 1) {
    return { status: "ambiguous", candidates: matched };
  }
  return { status: "none" };
}
