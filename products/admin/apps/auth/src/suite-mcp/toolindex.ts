/**
 * Pure, and built from the listing the gateway already holds, so it indexes exactly what this person reaches
 * on this connection. BM25 over weighted fields, with light stemming; no embeddings and no network. Words the
 * tools do not use are in `toolindex-words.ts`.
 */

import { editDistance } from "@codefox/shared/text/edit-distance.ts";
import { APP_NAMES, ASKING, PHRASES, PRODUCT_WORDS, SPELLINGS, STOPWORDS, SUITE_SYNONYMS, SYNONYM_GROUPS, WRITE_VERBS } from "./toolindex-words";

export interface IndexableTool {
  name: string;
  title?: unknown;
  description?: unknown;
  inputSchema?: unknown;
  annotations?: unknown;
}

const SPELLING = new Map<string, string>(
  SPELLINGS.flatMap(([us, uk]) => ["", "s", "ed", "ing", "er", "ers", "ful"].map((suffix) => [us + suffix, uk + suffix] as const)),
);

function spelling(word: string): string {
  const listed = SPELLING.get(word);
  if (listed) return listed;
  return word.replace(/^([a-z]{3,})iz(e|es|ed|ing|ation|ations|er|ers)$/, "$1is$2").replace(/^([a-z]{2,})yz(e|es|ed|ing)$/, "$1ys$2");
}

/** The same for a query and a tool. A final e goes too: "archived" and "archive" are both "archiv". */
function stem(word: string): string {
  let stemmed = STEMS.get(word);
  if (stemmed === undefined) {
    const base = strip(spelling(word));
    stemmed = base.length > 3 && base.endsWith("e") ? base.slice(0, -1) : base;
    if (STEMS.size >= MAX_STEMS) STEMS.clear();
    STEMS.set(word, stemmed);
  }
  return stemmed;
}

/** Much of what building an index costs. Bounded, as queries bring words too. */
const STEMS = new Map<string, string>();
const MAX_STEMS = 50_000;

function strip(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("sses")) return word.slice(0, -2);
  if (/(?:ss|us|is)$/.test(word)) return word;
  if (/(?:x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("ing") && word.length > 5) return word.slice(0, -3);
  if (word.endsWith("ed") && word.length > 4) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  return word;
}

const words = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOPWORDS.has(w));

function tokens(text: string): string[] {
  return words(text).map(stem);
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

interface Property {
  type?: unknown;
  enum?: unknown;
  description?: unknown;
  items?: { type?: unknown };
}

const propertiesOf = (schema: unknown): Record<string, Property> => {
  const p = (schema as { properties?: unknown } | undefined)?.properties;
  return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, Property>) : {};
};

const requiredOf = (schema: unknown): Set<string> => {
  const r = (schema as { required?: unknown } | undefined)?.required;
  return new Set(Array.isArray(r) ? r.filter((x): x is string => typeof x === "string") : []);
};

function typeWord(p: Property): string {
  if (Array.isArray(p.enum) && p.enum.length > 0 && p.enum.length <= 4 && p.enum.every((e) => typeof e === "string")) {
    return p.enum.map((e) => JSON.stringify(e)).join("|");
  }
  const one = (t: unknown, items?: { type?: unknown }): string => {
    if (t === "array") return `${typeof items?.type === "string" ? items.type : "any"}[]`;
    return typeof t === "string" ? t : "any";
  };
  if (Array.isArray(p.type)) return p.type.map((t) => one(t, p.items)).join("|");
  return one(p.type, p.items);
}

const SIGNATURE_PARAMS = 8;

/**
 * `fennec_assign_leads(leadIds: string[], ownerId: string|null)`. Required parameters first; an optional one
 * ends in `?`; `confirm` is left out, as the gateway answers it.
 */
function signature(tool: IndexableTool): string {
  const props = propertiesOf(tool.inputSchema);
  const required = requiredOf(tool.inputSchema);
  const names = Object.keys(props).filter((n) => n !== "confirm");
  names.sort((a, b) => Number(required.has(b)) - Number(required.has(a)));
  const shown = names.slice(0, SIGNATURE_PARAMS).map((n) => `${n}${required.has(n) ? "" : "?"}: ${typeWord(props[n]!)}`);
  const more = names.length - shown.length;
  return `${tool.name}(${shown.join(", ")}${more > 0 ? `, …${more} more` : ""})`;
}

const SUMMARY_CHARS = 140;

/**
 * The first sentence as a line shows it (cut to `SUMMARY_CHARS`), and everything else, from the start of the
 * word it cut, so every word is in exactly one of the two. Whitespace is collapsed first, so a newline ends no
 * sentence.
 */
function split(description: unknown): { first: string; cut: boolean; rest: string } {
  const text = str(description).replace(/^[A-Z][\w ]{0,20}: /, "").replace(/\s+/g, " ").trim();
  const sentence = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
  const after = text.slice(sentence.length);
  if (sentence.length <= SUMMARY_CHARS) return { first: sentence, cut: false, rest: after };
  const shown = sentence.slice(0, SUMMARY_CHARS - 1);
  const wordStart = /\s/.test(sentence[shown.length] ?? " ") ? shown.length : shown.lastIndexOf(" ") + 1;
  return { first: shown.trimEnd(), cut: true, rest: `${sentence.slice(wordStart)}${after}` };
}

/** Without the `Fennec: ` the gateway prefixed (the name says the product). */
export function summary(description: unknown): string {
  const { first, cut } = split(description);
  return cut ? `${first}…` : first;
}

/**
 * `read`, `write`, or `destructive`, with `, external` for one that sends or pays outside the suite. Unset
 * hints follow MCP's defaults (not read-only, destructive, open-world), the cautious answer.
 */
export function effect(annotations: unknown): string {
  const a = (annotations ?? {}) as { readOnlyHint?: unknown; destructiveHint?: unknown; openWorldHint?: unknown };
  if (a.readOnlyHint === true) return "read";
  const kind = a.destructiveHint === false ? "write" : "destructive";
  return a.openWorldHint === false ? kind : `${kind}, external`;
}

export const line = (tool: IndexableTool): string => `${signature(tool)} [${effect(tool.annotations)}] ${summary(tool.description)}`;

/**
 * Another tool's name in a description (`from list_pipelines`) says where an argument comes from, not what
 * this tool does.
 */
const withoutToolNames = (text: string) => text.replace(/\b[a-z0-9]+(?:_[a-z0-9]+)+\b/g, " ");

const rest = (description: unknown) => split(description).rest;

/** They name what the tool can set or filter by. */
const valuesOf = (p: Property) =>
  Array.isArray(p.enum) ? p.enum.filter((v): v is string => typeof v === "string").slice(0, 24).join(" ") : "";

/**
 * The name and the first sentence say what the tool does; the rest of a long description would otherwise
 * outweigh both.
 */
const FIELDS = [
  { weight: 3, text: (t: IndexableTool) => t.name.replace(/^[a-z0-9]+_/, "") },
  { weight: 2, text: (t: IndexableTool) => str(t.title) },
  { weight: 1.5, text: (t: IndexableTool) => withoutToolNames(summary(t.description)) },
  { weight: 0.3, text: (t: IndexableTool) => withoutToolNames(rest(t.description)) },
  // Its words count for the tool, but one it runs together ("hangup" in `hangupBinUrl`) is not a word the tool
  // writes (`spoken`), so "hangup" typed for "hang up" is still read apart.
  { weight: 0.5, identifier: true, text: (t: IndexableTool) => Object.keys(propertiesOf(t.inputSchema)).join(" ") },
  {
    weight: 0.5,
    text: (t: IndexableTool) =>
      Object.values(propertiesOf(t.inputSchema))
        .map((p) => `${withoutToolNames(str(p.description))} ${valuesOf(p)}`)
        .join(" "),
  },
  {
    weight: 0.5,
    text: (t: IndexableTool) => {
      const prefix = t.name.split("_", 1)[0]!;
      return prefix in PRODUCT_WORDS ? `${prefix} ${PRODUCT_WORDS[prefix]}` : "";
    },
  },
] as const;

const K1 = 1.2;
const B = 0.3;

const SYNONYMS: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, Set<string>>();
  for (const group of SYNONYM_GROUPS) {
    const words = [...new Set(group.split(" ").map(stem))];
    for (const w of words) {
      const set = map.get(w) ?? new Set<string>();
      for (const other of words) if (other !== w) set.add(other);
      map.set(w, set);
    }
  }
  return new Map([...map].map(([w, set]) => [w, [...set]]));
})();

const SUITE_SYNONYM_TERMS = new Map<string, Array<{ term: string; equal: boolean }>>(
  Object.entries(SUITE_SYNONYMS).map(([word, also]) => [
    stem(word),
    also.split(" ").flatMap((w) => tokens(w.replace(/^=/, "")).map((term) => ({ term, equal: w.startsWith("=") }))),
  ]),
);

/** Against the word itself (1). */
const SYNONYM_WEIGHT = 0.6;
const PREFIX_WEIGHT = 0.8;
const TYPO_WEIGHT = [1, 0.7, 0.5] as const;
/** Shortest first; past that it is not yet a word. */
const MAX_PREFIX_TERMS = 24;
/** "move deals stage" is asking for that tool. */
const WHOLE_NAME_BOOST = 1.25;
/**
 * Over another app's tools that share its words, and another app's tool that names it ("look the visitor up in
 * Fennec" is Culpeo's `get_fennec_person`).
 */
const NAMED_APP_BOOST = 2;
const NAME_COVER = 0.5;
/** Each word of what an app is for lifts that app's tools, up to `DOMAIN_MAX`. */
const DOMAIN_BOOST = 0.15;
const DOMAIN_MAX = 2;
/** A question ("who still needs to sign") lifts the tools that only read. */
const ASKING_BOOST = 1.15;

/**
 * Access to every other app is given in Admin, so "give her access to Corsac" names Corsac and means Admin:
 * such a query lifts Admin's tools as much as that app's.
 */
const ACCESS_APP = "admin";
const ACCESS_TERMS = new Set(tokens("access grant revoke"));

const DOMAIN = new Map<string, string[]>();
for (const [prefix, text] of Object.entries(PRODUCT_WORDS)) {
  for (const term of new Set(tokens(text))) DOMAIN.set(term, [...(DOMAIN.get(term) ?? []), prefix]);
}

/** Its product's own hint, else its first word. */
function readsOnly(tool: IndexableTool): boolean {
  const hinted = (tool.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint;
  if (typeof hinted === "boolean") return hinted;
  return !WRITE_VERBS.has(tool.name.replace(/^[a-z0-9]+_/, "").split("_", 1)[0]!);
}

interface ToolIndex {
  tools: readonly IndexableTool[];
  byName: ReadonlyMap<string, IndexableTool>;
  postings: ReadonlyMap<string, ReadonlyArray<readonly [doc: number, tf: number]>>;
  len: Float64Array;
  avgLen: number;
  /** Its prefix aside, for the whole-name match. */
  nameTerms: ReadonlyArray<readonly string[]>;
  reads: readonly boolean[];
  vocabByLength: ReadonlyMap<number, readonly string[]>;
  /** Its shortest written form ("archiv" is "archive"), to say what a typo was read as. */
  surface: ReadonlyMap<string, string>;
  /**
   * The terms tools write in a name, title or description; a parameter's name alone is an identifier, not
   * writing.
   */
  spoken: ReadonlySet<string>;
}

function buildIndex(tools: readonly IndexableTool[]): ToolIndex {
  const postings = new Map<string, Array<[number, number]>>();
  const len = new Float64Array(tools.length);
  const nameTerms: string[][] = [];
  const surface = new Map<string, string>();
  const spoken = new Set<string>();
  tools.forEach((tool, doc) => {
    const counts = new Map<string, number>();
    for (const field of FIELDS) {
      for (const word of words(field.text(tool))) {
        const term = stem(word);
        const seen = surface.get(term);
        if (seen === undefined || word.length < seen.length) surface.set(term, word);
        if (!("identifier" in field)) spoken.add(term);
        counts.set(term, (counts.get(term) ?? 0) + field.weight);
        len[doc]! += field.weight;
      }
    }
    for (const [term, tf] of counts) {
      const list = postings.get(term);
      if (list) list.push([doc, tf]);
      else postings.set(term, [[doc, tf]]);
    }
    nameTerms.push([...new Set(tokens(FIELDS[0].text(tool)))]);
  });
  const avgLen = tools.length ? len.reduce((a, b) => a + b, 0) / tools.length : 1;
  const vocabByLength = new Map<number, string[]>();
  for (const term of postings.keys()) {
    const list = vocabByLength.get(term.length);
    if (list) list.push(term);
    else vocabByLength.set(term.length, [term]);
  }
  for (const list of vocabByLength.values()) list.sort();
  return { tools, byName: new Map(tools.map((t) => [t.name, t])), postings, len, avgLen, nameTerms, reads: tools.map(readsOnly), vocabByLength, surface, spoken };
}

/** None under four letters (too many near neighbours), one up to six, two past that. */
const typosAllowed = (word: string): number => (word.length < 4 ? 0 : word.length <= 6 ? 1 : 2);

interface Variant {
  term: string;
  weight: number;
}

/**
 * The word itself, its synonyms, and, only when the index has never seen the word, its completions or else its
 * nearest spellings. A word the index knows is never "corrected".
 */
function variantsOf(index: ToolIndex, word: string): { variants: Variant[]; readAs?: string } {
  const variants: Variant[] = [];
  const known = index.postings.has(word);
  if (known) variants.push({ term: word, weight: 1 });
  for (const s of SYNONYMS.get(word) ?? []) if (index.postings.has(s)) variants.push({ term: s, weight: SYNONYM_WEIGHT });
  // In full for the same thing under another name, or for a word no tool uses.
  let directed = false;
  for (const { term, equal } of SUITE_SYNONYM_TERMS.get(word) ?? []) {
    if (!index.postings.has(term)) continue;
    variants.push({ term, weight: equal || !known ? 1 : SYNONYM_WEIGHT });
    directed = true;
  }
  if (known || directed) return { variants };

  if (word.length >= 3) {
    const completions: string[] = [];
    for (const [length, terms] of index.vocabByLength) {
      if (length <= word.length) continue;
      for (const t of terms) if (t.startsWith(word)) completions.push(t);
    }
    completions.sort((a, b) => a.length - b.length || a.localeCompare(b));
    for (const t of completions.slice(0, MAX_PREFIX_TERMS)) variants.push({ term: t, weight: PREFIX_WEIGHT });
    if (completions.length) return { variants };
  }

  const max = typosAllowed(word);
  if (!max) return { variants };
  const near: Array<{ term: string; d: number }> = [];
  for (let length = word.length - max; length <= word.length + max; length++) {
    for (const t of index.vocabByLength.get(length) ?? []) {
      const d = editDistance(word, t, max);
      if (d <= max) near.push({ term: t, d });
    }
  }
  if (!near.length) return { variants };
  // A typo rarely changes the first letter ("asign" is "assign", not "sign"), then the commoner word wins.
  const keepsFirst = (t: string) => (t[0] === word[0] ? 0 : 1);
  near.sort(
    (a, b) =>
      a.d - b.d ||
      keepsFirst(a.term) - keepsFirst(b.term) ||
      index.postings.get(b.term)!.length - index.postings.get(a.term)!.length ||
      a.term.localeCompare(b.term),
  );
  const best = near[0]!.d;
  for (const n of near.filter((x) => x.d === best).slice(0, 4)) variants.push({ term: n.term, weight: TYPO_WEIGHT[n.d]! });
  return { variants, readAs: index.surface.get(near[0]!.term) ?? near[0]!.term };
}

/**
 * A word no tool writes that is two the index knows, run together ("hangup"). A stopword half ("up") is
 * dropped, as it would be written apart. Anything else is unchanged.
 */
function splitCompound(index: ToolIndex, word: string): string[] {
  if (word.length < 5 || index.spoken.has(stem(word))) return [word];
  for (let i = 2; i <= word.length - 2; i++) {
    const halves = [word.slice(0, i), word.slice(i)];
    const known = halves.filter((h) => index.postings.has(stem(h)));
    if (known.length && halves.every((h) => known.includes(h) || STOPWORDS.has(h))) return known;
  }
  return [word];
}

interface SearchOptions {
  prefix?: string;
  limit: number;
}

interface SearchResult {
  tools: IndexableTool[];
  /** As [typed, read as], to say so beside the results. */
  readAs: Array<[string, string]>;
}

/**
 * Best first. Each query word scores the best of its variants, so an expansion never counts twice; a tool
 * matching more of the words ranks above one matching fewer; an exact tool name always comes first. Only
 * stopwords, or no near match, finds nothing.
 */
export function search(index: ToolIndex, query: string, opts: SearchOptions): SearchResult {
  const inScope = (doc: number) => !opts.prefix || index.tools[doc]!.name.startsWith(`${opts.prefix}_`);
  const pinned = index.byName.get(query.trim().toLowerCase());
  const phrased = PHRASES.reduce((q, [phrase, meaning]) => q.replace(phrase, ` ${meaning} `), query.toLowerCase());
  // A number ("40k", a phone number) says which record, never which tool.
  const typed = [
    ...new Map(
      words(phrased)
        .filter((w) => !/^\d+$/.test(w))
        .flatMap((w) => splitCompound(index, w))
        .map((w) => [stem(w), w]),
    ).entries(),
  ];
  const n = index.tools.length;
  const readAs: Array<[string, string]> = [];

  const total = new Map<number, number>();
  const matched = new Map<number, number>();
  const reached = new Set<string>();
  const apps = new Map(
    Object.keys(PRODUCT_WORDS).flatMap((p) => [p, ...tokens(APP_NAMES[p] ?? "")].map((w) => [stem(w), p] as const)),
  );
  const named = new Set<string>();
  const expanded = typed.map(([word, written]) => {
    // A known app name is not a typo: look for it before spelling corrections.
    const prefix = apps.get(word);
    const found = variantsOf(index, prefix ? stem(prefix) : word);
    if (found.readAs) readAs.push([written, found.readAs]);
    // Spelled right or read from a typo ("fenec" is fennec).
    const app = prefix ?? (found.readAs ? apps.get(stem(found.readAs)) : undefined);
    if (app) named.add(app);
    return { app, variants: found.variants };
  });
  // A word naming an app says where to look, not what to do: it is matched as a word only when the query has
  // nothing else ("fennec" alone).
  const onlyApps = !expanded.some((e) => !e.app);
  const scoring = onlyApps ? expanded : expanded.filter((e) => !e.app);
  // A query of nothing but app names asks for those apps' tools, not tools that mention them.
  const inApps = (doc: number) => !onlyApps || named.has(index.tools[doc]!.name.split("_", 1)[0]!);
  for (const { variants } of scoring) {
    const best = new Map<number, number>();
    for (const { term, weight } of variants) {
      reached.add(term);
      const list = index.postings.get(term)!;
      const idf = Math.log(1 + (n - list.length + 0.5) / (list.length + 0.5));
      for (const [doc, tf] of list) {
        if (!inScope(doc) || !inApps(doc)) continue;
        const s = (weight * idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * index.len[doc]!) / index.avgLen));
        if (s > (best.get(doc) ?? 0)) best.set(doc, s);
      }
    }
    for (const [doc, s] of best) {
      total.set(doc, (total.get(doc) ?? 0) + s);
      matched.set(doc, (matched.get(doc) ?? 0) + 1);
    }
  }

  // An app named beside access ("access to Corsac") also lifts Admin.
  const boosts = new Map<string, number>([...named].map((app) => [app, NAMED_APP_BOOST]));
  if (named.size && !named.has(ACCESS_APP) && typed.some(([w]) => ACCESS_TERMS.has(w))) boosts.set(ACCESS_APP, NAMED_APP_BOOST);
  const domainHits = new Map<string, number>();
  for (const term of reached) for (const app of DOMAIN.get(term) ?? []) domainHits.set(app, (domainHits.get(app) ?? 0) + 1);
  for (const [app, count] of domainHits) boosts.set(app, (boosts.get(app) ?? 1) * Math.min(DOMAIN_MAX, 1 + DOMAIN_BOOST * count));
  const asking = query.toLowerCase().split(/[^a-z]+/).some((w) => ASKING.has(w));

  const scored: Array<{ doc: number; score: number }> = [];
  for (const [doc, raw] of total) {
    const tool = index.tools[doc]!;
    if (tool === pinned) continue;
    let score = raw * (0.5 + (0.5 * matched.get(doc)!) / scoring.length);
    const name = index.nameTerms[doc]!;
    if (name.length > 0 && name.every((t) => reached.has(t))) score *= WHOLE_NAME_BOOST;
    if (name.length > 0) score *= 1 + (NAME_COVER * name.filter((t) => reached.has(t)).length) / name.length;
    score *= Math.max(boosts.get(tool.name.split("_", 1)[0]!) ?? 1, name.some((t) => named.has(apps.get(t) ?? "")) ? NAMED_APP_BOOST : 1);
    if (asking && index.reads[doc]) score *= ASKING_BOOST;
    scored.push({ doc, score });
  }
  scored.sort((a, b) => b.score - a.score || index.tools[a.doc]!.name.localeCompare(index.tools[b.doc]!.name));
  const hits = scored.map((s) => index.tools[s.doc]!);
  const first = pinned && (!opts.prefix || pinned.name.startsWith(`${opts.prefix}_`)) ? [pinned] : [];
  return { tools: [...first, ...hits].slice(0, opts.limit), readAs };
}

const INDEX_CACHE_MAX = 32;
const indexCache = new Map<string, ToolIndex>();

/** FNV-1a over what the index reads of a listing: what changes the index changes the key. */
function fingerprint(tools: readonly IndexableTool[]): string {
  let h = 0x811c9dc5;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    h = Math.imul(h ^ 0x1f, 0x01000193);
  };
  for (const t of tools) {
    feed(t.name);
    feed(str(t.title));
    feed(str(t.description));
    for (const [k, p] of Object.entries(propertiesOf(t.inputSchema))) {
      feed(k);
      feed(str(p.description));
      feed(valuesOf(p));
    }
    feed(String((t.annotations as { readOnlyHint?: unknown } | undefined)?.readOnlyHint));
  }
  return `${tools.length}:${(h >>> 0).toString(36)}`;
}

/**
 * Every person whose connection reaches the same tools shares one. A listing that changes is a new key; the
 * oldest key goes when full.
 */
export function cachedIndex(tools: readonly IndexableTool[]): ToolIndex {
  const key = fingerprint(tools);
  const hit = indexCache.get(key);
  if (hit) {
    indexCache.delete(key);
    indexCache.set(key, hit);
    return hit;
  }
  const built = buildIndex(tools);
  if (indexCache.size >= INDEX_CACHE_MAX) indexCache.delete(indexCache.keys().next().value!);
  indexCache.set(key, built);
  return built;
}
