export type SupportedLanguage = "en" | "sk";

const COMBINING_MARKS = /[\u0300-\u036f]/g;

export function foldText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase();
}

export function normalizeText(value: string): string {
  return foldText(value)
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const SK_MARKERS = [
  "kde",
  "je",
  "som",
  "chcem",
  "potrebujem",
  "vezmi",
  "ma",
  "mi",
  "trasu",
  "trasa",
  "branu",
  "brana",
  "brane",
  "toaleta",
  "toalety",
  "lekaren",
  "lekarne",
  "zmen",
  "zrus",
  "prosim",
  "naviguj",
  "prejdi",
];

const EN_MARKERS = [
  "where",
  "is",
  "the",
  "take",
  "me",
  "to",
  "change",
  "my",
  "route",
  "cancel",
  "stop",
  "please",
  "gate",
  "restroom",
  "pharmacy",
  "navigate",
  "walk",
];

function countMarkers(text: string, markers: readonly string[]): number {
  const tokens = new Set(normalizeText(text).split(" ").filter(Boolean));
  return markers.filter((marker) => tokens.has(marker)).length;
}

/** EN/SK are the supported assistant languages; ambiguous input defaults to EN. */
export function detectLanguage(text: string): SupportedLanguage {
  const skScore = countMarkers(text, SK_MARKERS);
  const enScore = countMarkers(text, EN_MARKERS);
  return skScore > enScore ? "sk" : "en";
}
