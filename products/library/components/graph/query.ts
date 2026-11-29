/**
 * The graph's query bar as text:
 *
 *   space:Sales kind:docs by:mohammed agent:yes changed:<30d linked:no tag:pricing "brochure"
 *
 * `parseQuery` cuts a string into tokens (and `stringifyToken` writes one back), `resolveQuery` turns the tokens into
 * `Filters` against a model, and `suggest` completes the word being typed. Pure: no DOM, nothing thrown at a
 * reader. A value the model does not know is an invalid token carrying its reason, and the rest still applies.
 * `GraphQuery.tsx` draws it; the lens, focus and pins are `url-state.ts`'s.
 */
import { matches, type Filters, type GraphModel } from "./model";

export type QueryKey = "space" | "kind" | "by" | "agent" | "changed" | "linked" | "tag";

export const QUERY_KEYS: readonly QueryKey[] = ["space", "kind", "by", "agent", "changed", "linked", "tag"];

const KEY_WORDS: Record<QueryKey, string> = {
  space: "Space",
  kind: "Kind of page",
  by: "Last written by",
  agent: "Written by an agent",
  changed: "Changed",
  linked: "Linked",
  tag: "Tag",
};

/** What the query bar says each kind is called; the payload's `KIND_CODES` order. */
const KIND_NAMES = ["docs", "files", "artifacts"] as const;

const DAY = 86_400;
const UNIT_SECONDS: Record<string, number> = { h: 3_600, d: DAY, w: 7 * DAY, m: 30 * DAY, y: 365 * DAY };

/** A token as written: where it sits in the string, its key (null for free text) and its unquoted value. */
export interface RawToken {
  key: QueryKey | null;
  value: string;
  raw: string;
  start: number;
  end: number;
}

export interface ResolvedToken extends RawToken {
  valid: boolean;
  /** Why it is invalid, in words for a tooltip. */
  reason?: string;
  /** What it resolved to, as the bar should name it ("Sales" for `space:sal`). */
  label: string;
}

export interface ResolvedQuery {
  tokens: ResolvedToken[];
  filters: Filters;
  invalid: ResolvedToken[];
  /** The free-text terms, lowercased. */
  text: string[];
  /** Whether a title holds every free-text term. */
  matchText: (title: string) => boolean;
}

const unquote = (s: string): string => s.replace(/"/g, "");

function keyOf(word: string): QueryKey | null {
  const k = word.toLowerCase();
  return (QUERY_KEYS as readonly string[]).includes(k) ? (k as QueryKey) : null;
}

/** Cut a query into tokens. A `"` opens or closes a quote, inside which whitespace belongs to the token. */
export function parseQuery(q: string): RawToken[] {
  const out: RawToken[] = [];
  let i = 0;
  while (i < q.length) {
    if (/\s/.test(q[i]!)) {
      i++;
      continue;
    }
    const start = i;
    let quoted = false;
    while (i < q.length && (quoted || !/\s/.test(q[i]!))) {
      if (q[i] === '"') quoted = !quoted;
      i++;
    }
    const raw = q.slice(start, i);
    const colon = raw.indexOf(":");
    const key = colon > 0 ? keyOf(raw.slice(0, colon)) : null;
    const value = unquote(key ? raw.slice(colon + 1) : raw).trim();
    if (!key && !value) continue;
    out.push({ key, value, raw, start, end: i });
  }
  return out;
}

/** A token written out: a value with whitespace is quoted, and a quote inside it is dropped. */
export function stringifyToken(key: QueryKey | null, value: string): string {
  const v = unquote(value).trim();
  const body = /\s/.test(v) ? `"${v}"` : v;
  return key ? `${key}:${body}` : body;
}

/** The query with one token taken out. */
export function removeToken(q: string, token: Pick<RawToken, "start" | "end">): string {
  return (q.slice(0, token.start) + q.slice(token.end)).replace(/\s{2,}/g, " ").replace(/^\s+/, "");
}

/**
 * A query split at the word being typed: everything up to the last whitespace outside a quote is `committed`
 * (drawn as chips), the rest is `draft` (the input's text). A query ending in whitespace has no draft.
 */
export function splitDraft(q: string): { committed: string; draft: string } {
  let quoted = false;
  let cut = 0;
  for (let i = 0; i < q.length; i++) {
    if (q[i] === '"') quoted = !quoted;
    else if (!quoted && /\s/.test(q[i]!)) cut = i + 1;
  }
  return { committed: q.slice(0, cut), draft: q.slice(cut) };
}

export type Resolved<T> = { ok: true; value: T; label: string } | { ok: false; reason: string };

/**
 * A name against a list: exactly, else by the start of the whole name, else by the start of any word in it
 * ("mohammed" finds "Mohammed Khan"). A tier with one hit wins; with several it is ambiguous, never a guess.
 */
export function pickByName(value: string, names: readonly string[], what: string): Resolved<number> {
  const v = value.toLowerCase().replace(/^#/, "");
  if (!v) return { ok: false, reason: `Name ${what}` };
  const lower = names.map((n) => n.toLowerCase());
  const tiers: Array<(n: string) => boolean> = [
    (n) => n === v,
    (n) => n.startsWith(v),
    (n) => n.split(/[\s\-_/]+/).some((w) => w.startsWith(v)),
  ];
  for (const test of tiers) {
    const hits = lower.flatMap((n, i) => (test(n) ? [i] : []));
    if (hits.length === 1) return { ok: true, value: hits[0]!, label: names[hits[0]!]! };
    if (hits.length > 1) {
      // Several spellings of one name (two authors called the same) are still several.
      const shown = hits.slice(0, 3).map((i) => names[i]).join(", ");
      return { ok: false, reason: `"${value}" could be ${shown}${hits.length > 3 ? " and more" : ""}` };
    }
  }
  return { ok: false, reason: `No ${what} called "${value}"` };
}

/** `30d`, `2w`, `12h` in seconds, or null. */
export function parseSpan(s: string): number | null {
  const m = /^(\d{1,4})([hdwmy])$/i.exec(s);
  return m ? Number(m[1]) * UNIT_SECONDS[m[2]!.toLowerCase()]! : null;
}

/** `2026-10-01` as seconds since the epoch (UTC midnight), or null for anything that is not a real date. */
export function parseDay(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
  return ms / 1000;
}

const YES = ["yes", "true", "y"];
const NO = ["no", "false", "n"];

function resolveChanged(model: GraphModel, value: string): Resolved<Pick<Filters, "changedWithin" | "changedBefore" | "changedAfter">> {
  const m = /^([<>])\s*(.+)$/.exec(value);
  const bad: Resolved<never> = { ok: false, reason: `Write changed: as <30d, >7d or <2026-10-01` };
  if (!m) return bad;
  const less = m[1] === "<";
  const span = parseSpan(m[2]!);
  if (span !== null) {
    // `<30d` is newer than 30 days ago; `>7d` is older than a week.
    return less
      ? { ok: true, value: { changedWithin: span }, label: `Changed within ${m[2]}` }
      : { ok: true, value: { changedBefore: model.payload.at - span }, label: `Changed over ${m[2]} ago` };
  }
  const day = parseDay(m[2]!);
  if (day === null) return bad;
  return less
    ? { ok: true, value: { changedBefore: day }, label: `Changed before ${m[2]}` }
    : { ok: true, value: { changedAfter: day + DAY }, label: `Changed after ${m[2]}` };
}

/** A query against a model: its tokens (each valid or told why not), the filters the valid ones make, and the text matcher. */
export function resolveQuery(model: GraphModel, q: string): ResolvedQuery {
  const { spaces, authors, tags } = model.payload;
  const filters: Filters = {};
  const text: string[] = [];
  const seen = new Set<QueryKey>();
  const tokens: ResolvedToken[] = parseQuery(q).map((t) => {
    const done = (valid: boolean, label: string, reason?: string): ResolvedToken => ({ ...t, valid, label, reason });
    if (!t.key) {
      text.push(t.value.toLowerCase());
      return done(true, t.value);
    }
    if (!t.value) return done(false, t.raw, `Give ${t.key}: a value`);
    if (seen.has(t.key)) return done(false, t.value, `Only one ${t.key}: at a time`);
    const fail = (reason: string) => done(false, t.value, reason);
    switch (t.key) {
      case "space": {
        // A space answers to its name or its slug.
        const r = pickByName(t.value, spaces.map((s) => s.name), "space");
        const bySlug = r.ok ? r : pickByName(t.value, spaces.map((s) => s.slug), "space");
        if (!bySlug.ok) return fail(r.ok ? bySlug.reason : r.reason);
        filters.space = bySlug.value;
        seen.add("space");
        return done(true, spaces[bySlug.value]!.name);
      }
      case "kind": {
        const r = pickByName(t.value, KIND_NAMES, "kind");
        if (!r.ok) return fail(r.reason);
        filters.kind = r.value;
        seen.add("kind");
        return done(true, r.label[0]!.toUpperCase() + r.label.slice(1));
      }
      case "by": {
        const r = pickByName(t.value, authors.map((a) => a.name), "author");
        if (!r.ok) return fail(r.reason);
        filters.author = r.value;
        seen.add("by");
        return done(true, r.label);
      }
      case "tag": {
        const r = pickByName(t.value, tags, "tag");
        if (!r.ok) return fail(r.reason);
        filters.tag = r.value;
        seen.add("tag");
        return done(true, `#${r.label}`);
      }
      case "agent": {
        const v = t.value.toLowerCase();
        if (!YES.includes(v)) return fail(NO.includes(v) ? "Only agent:yes is a filter" : "Write agent:yes");
        filters.agents = true;
        seen.add("agent");
        return done(true, "Written by an agent");
      }
      case "linked": {
        const v = t.value.toLowerCase();
        if (!YES.includes(v) && !NO.includes(v)) return fail("Write linked:yes or linked:no");
        filters.linked = YES.includes(v);
        seen.add("linked");
        return done(true, filters.linked ? "Linked" : "Not linked");
      }
      case "changed": {
        const r = resolveChanged(model, t.value);
        if (!r.ok) return fail(r.reason);
        Object.assign(filters, r.value);
        seen.add("changed");
        return done(true, r.label);
      }
    }
  });
  if (text.length) filters.text = text;
  return {
    tokens,
    filters,
    invalid: tokens.filter((t) => !t.valid),
    text,
    matchText: (title) => {
      const lower = title.toLowerCase();
      return text.every((t) => lower.includes(t));
    },
  };
}

export interface Suggestion {
  /** What the list shows ("Sales"). */
  label: string;
  /** What choosing it writes into the query ("space:Sales", "space:" for a key). */
  token: string;
  /** Pages it matches; absent for a key. */
  count?: number;
  /** A line beside it ("Space"). */
  hint?: string;
  /** A key finishes at its colon and stays open for the value. */
  isKey?: boolean;
}

const MAX_SUGGESTIONS = 8;

/** A time range as an option, with the pages it holds. */
function changedOption(model: GraphModel, value: string): { label: string; value: string; count: number } {
  const r = resolveChanged(model, value);
  if (!r.ok) return { label: value, value, count: 0 };
  let count = 0;
  for (const v of matches(model, r.value)) count += v;
  return { label: r.label, value, count };
}

function counted(model: GraphModel, key: QueryKey): Array<{ label: string; value: string; count: number }> {
  const { nodes, spaces, authors, tags } = model.payload;
  const n = model.n;
  switch (key) {
    case "space": {
      const c = new Array<number>(spaces.length).fill(0);
      for (let i = 0; i < n; i++) c[nodes.space[i]!]!++;
      return spaces.map((s, k) => ({ label: s.name, value: s.name, count: c[k]! }));
    }
    case "kind": {
      const c = [0, 0, 0];
      for (let i = 0; i < n; i++) c[nodes.kind[i]!]!++;
      return KIND_NAMES.map((name, k) => ({ label: name[0]!.toUpperCase() + name.slice(1), value: name, count: c[k]! }));
    }
    case "by": {
      const c = new Array<number>(authors.length).fill(0);
      for (let i = 0; i < n; i++) for (const a of nodes.authors[i]!) c[a]!++;
      return authors.map((a, k) => ({ label: a.name, value: a.name, count: c[k]! }));
    }
    case "tag": {
      const c = new Array<number>(tags.length).fill(0);
      for (let i = 0; i < n; i++) for (const t of nodes.tags[i]!) c[t]!++;
      return tags.map((t, k) => ({ label: `#${t}`, value: t, count: c[k]! }));
    }
    case "agent": {
      let yes = 0;
      for (let i = 0; i < n; i++) if (nodes.aiAt[i]) yes++;
      return [{ label: "Written by an agent", value: "yes", count: yes }];
    }
    case "linked": {
      let no = 0;
      for (let i = 0; i < n; i++) if (model.unlinked[i]) no++;
      return [
        { label: "Linked", value: "yes", count: n - no },
        { label: "Not linked", value: "no", count: no },
      ];
    }
    case "changed": {
      return ["<7d", "<30d", "<90d", ">30d", ">1y"].map((v) => changedOption(model, v));
    }
  }
}

/**
 * What to offer for the word being typed. Nothing typed, or a word that starts a key, offers the keys; a key and a
 * colon offer its values with how many pages each holds, the biggest first (a time range keeps its order).
 */
export function suggest(model: GraphModel, partial: string, limit = MAX_SUGGESTIONS): Suggestion[] {
  const p = partial.trimStart();
  const colon = p.indexOf(":");
  const key = colon > 0 ? keyOf(p.slice(0, colon)) : null;
  if (!key) {
    if (colon > 0) return [];
    const w = p.toLowerCase().replace(/"/g, "");
    return QUERY_KEYS.filter((k) => k.startsWith(w) && k !== w).map((k) => ({ label: `${k}:`, token: `${k}:`, hint: KEY_WORDS[k], isKey: true }));
  }
  const typed = unquote(p.slice(colon + 1)).trim().toLowerCase();
  const all = counted(model, key);
  const starts = (s: string) => s.toLowerCase().replace(/^#/, "").startsWith(typed.replace(/^#/, ""));
  const wordStarts = (s: string) => s.toLowerCase().split(/[\s\-_/]+/).some((w) => w.startsWith(typed.replace(/^#/, "")));
  let hits = typed ? all.filter((o) => starts(o.value) || starts(o.label)) : all;
  if (typed && !hits.length) hits = all.filter((o) => wordStarts(o.value));
  if (key !== "changed") hits = [...hits].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  // A range typed whole is offered as written when it is one.
  if (key === "changed" && typed && resolveChanged(model, typed).ok && !all.some((o) => o.value === typed)) hits = [changedOption(model, typed), ...hits];
  return hits.slice(0, limit).map((o) => ({ label: o.label, token: stringifyToken(key, o.value), count: o.count, hint: KEY_WORDS[key] }));
}
