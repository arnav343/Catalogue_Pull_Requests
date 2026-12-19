// Claim checker (pure): what an AI-written or merged product text asserts that its sources don't. Used by Fix-it and
// the merge copilot on top of the digit check, so "no invented facts" means facts, not only digits:
// - quantities with units, compared after conversion ("500 g" = "0.5 kg", "30 cm" = "300 mm");
// - certifications, standards and product properties (FSC, ISO 9706, EN 388, recycled, waterproof, ...);
// - marketing claims that channels and consumer law don't allow without proof ("best", "No. 1", "guaranteed");
// - a change of language.

const UNITS: Record<string, [dimension: string, factor: number]> = {
  mm: ["length", 0.001], cm: ["length", 0.01], m: ["length", 1],
  mg: ["mass", 0.000001], g: ["mass", 0.001], kg: ["mass", 1],
  ml: ["volume", 0.001], cl: ["volume", 0.01], l: ["volume", 1],
  pcs: ["count", 1], pc: ["count", 1], pieces: ["count", 1], sheets: ["count", 1], rolls: ["count", 1], pairs: ["pairs", 1],
  gsm: ["grammage", 1], "g/m²": ["grammage", 1], "g/m2": ["grammage", 1],
};
const QTY = /(\d+(?:[.,]\d+)?)\s*(g\/m²|g\/m2|gsm|mm|cm|mg|kg|ml|cl|pcs|pc|pieces|sheets|rolls|pairs|g|m|l)(?![\p{L}\d])/giu;

/** Quantities as "dimension:value in base units", e.g. "mass:0.5". */
export function quantities(text: string): Array<{ raw: string; number: string; key: string }> {
  return [...text.matchAll(QTY)].map((m) => {
    const n = Number(m[1].replace(",", "."));
    const [dim, f] = UNITS[m[2].toLowerCase()];
    return { raw: m[0], number: String(n), key: `${dim}:${Math.round(n * f * 1e9) / 1e9}` };
  });
}

const CLAIMS = /\b(FSC|PEFC|ISO\s?\d{3,5}|EN\s?\d{2,5}|DIN\s?\d{3,5}|CE|RoHS|REACH|Blue Angel|Blauer Engel|EU Ecolabel|Nordic Swan|FDA|BPA[- ]free|recycled|recyclable|biodegradable|compostable|food[- ]safe|waterproof|fireproof|flame[- ]retardant|antibacterial|acid[- ]free|vegan|organic|climate[- ]neutral|carbon[- ]neutral)\b/giu;
const MARKETING = /\b(best|No\.?\s?1|number one|guaranteed|unbeatable|cheapest|world'?s (?:best|first|leading)|revolutionary|perfect|100\s?% satisfaction|free shipping|limited offer|miracle)\b/giu;

const STOPWORDS: Record<string, string[]> = {
  en: ["the", "and", "with", "for", "of", "in", "is", "to", "a", "your"],
  de: ["der", "die", "das", "und", "mit", "für", "von", "ist", "ein", "eine"],
  fr: ["le", "la", "les", "et", "avec", "pour", "de", "des", "est", "une"],
  es: ["el", "la", "los", "las", "y", "con", "para", "de", "es", "una"],
};

/** The text's language by common words, or null when it is too short to tell. */
export function language(text: string): string | null {
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  let best: string | null = null, bestN = 0;
  for (const [lang, sw] of Object.entries(STOPWORDS)) {
    const n = words.filter((w) => sw.includes(w)).length;
    if (n > bestN) { best = lang; bestN = n; }
  }
  return bestN >= 3 ? best : null;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s-]+/g, " ").trim();

/** Numbers in `text` that are a unit conversion of a quantity in the sources (not invented). */
export function convertedNumbers(text: string, sources: string[]): Set<string> {
  const known = new Set(sources.flatMap((s) => quantities(s).map((q) => q.key)));
  return new Set(quantities(text).filter((q) => known.has(q.key)).map((q) => q.number));
}

/** Claims in `text` that none of `sources` makes; empty when the text asserts nothing new. */
export function checkClaims(text: string, sources: string[]): string[] {
  const problems: string[] = [];
  const known = new Set(sources.flatMap((s) => quantities(s).map((q) => q.key)));
  const newQty = quantities(text).filter((q) => !known.has(q.key)).map((q) => q.raw);
  if (newQty.length) problems.push(`States quantities the original doesn't: ${[...new Set(newQty)].join(", ")}.`);
  const srcClaims = new Set(sources.flatMap((s) => [...s.matchAll(CLAIMS)].map((m) => norm(m[0]))));
  const newClaims = [...new Set([...text.matchAll(CLAIMS)].map((m) => m[0]))].filter((c) => !srcClaims.has(norm(c)));
  if (newClaims.length) problems.push(`Adds claims the original doesn't make: ${newClaims.join(", ")}.`);
  const srcMarketing = new Set(sources.flatMap((s) => [...s.matchAll(MARKETING)].map((m) => norm(m[0]))));
  const newMarketing = [...new Set([...text.matchAll(MARKETING)].map((m) => m[0]))].filter((c) => !srcMarketing.has(norm(c)));
  if (newMarketing.length) problems.push(`Adds marketing claims that need proof: ${newMarketing.join(", ")}.`);
  const from = sources.map(language).find((l) => l !== null) ?? null, to = language(text);
  if (from && to && from !== to) problems.push(`Changes the language from ${from} to ${to}.`);
  return problems;
}
