import {
  GLOSSARY_NOTE_MAX,
  GLOSSARY_TERM_MAX,
  GLOSSARY_VARIANTS_MAX,
  type GlossaryEntry,
} from "./glossary";

/**
 * How the glossary learns from meetings, as pure functions: counting where a
 * term was said, reading what the model proposed, and folding each proposal
 * into the glossary or the suggestion queue without ever writing a term on its
 * own. No DB and no network, so all of it is tested directly
 * (lib/glossary-learn.test.ts); lib/glossary-scan.ts is the job that runs it.
 *
 * The one rule that shapes the rest: a proposal that touches a name the org
 * already has (the term, or one of its "sounds like" forms) is about that
 * entry, and becomes a suggestion to add the forms it lacks. Spellings are
 * merged into one entry; they never become a second entry.
 */

export const SUGGESTION_CATEGORIES = ["person", "company", "product", "acronym", "jargon", "other"] as const;
export type SuggestionCategory = (typeof SUGGESTION_CATEGORIES)[number];

export type SuggestionKind = "new" | "variants";
export type SuggestionStatus = "pending" | "accepted" | "dismissed";

export interface GlossarySuggestion {
  id: string;
  /** For `variants`, the existing entry's term. */
  term: string;
  kind: SuggestionKind;
  category: SuggestionCategory | null;
  soundsLike: string[];
  note: string | null;
  status: SuggestionStatus;
  createdAt: string;
  updatedAt: string;
}

/** What the model returns for one term, before anything trusts it. */
export interface Proposal {
  term: string;
  soundsLike: string[];
  note: string | null;
  category: SuggestionCategory | null;
}

/** At most this many pending suggestions per org; a full queue takes no new terms. */
export const SUGGESTIONS_PENDING_MAX = 100;
/** At most this many proposals read from one meeting. */
export const PROPOSALS_PER_MEETING_MAX = 15;
/** Below this many transcript characters, a meeting is too short to learn from. */
export const LEARN_MIN_TRANSCRIPT_CHARS = 400;
/** A model note is a one-line gloss, shorter than an admin's note may be. */
export const SUGGESTION_NOTE_MAX = Math.min(120, GLOSSARY_NOTE_MAX);

/** One line, no control characters, collapsed spaces (the same rule as lib/glossary.ts). */
export function cleanLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

const key = (s: string) => s.toLowerCase();

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every form of one name, longest first, as a whole-word, any-case pattern. */
function namesPattern(names: string[]): RegExp | null {
  const unique = [...new Set(names.map(cleanLine).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!unique.length) return null;
  const alt = unique.map((n) => n.split(" ").map(escapeRegex).join("\\s+")).join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alt})(?![\\p{L}\\p{N}_])`, "giu");
}

/** How often any of `names` is said in `text`, whole words, any case. */
export function countHits(text: string, names: string[]): number {
  const re = namesPattern(names);
  if (!re || !text) return 0;
  return text.match(re)?.length ?? 0;
}

/** Hits per term key (lower(term)) for every entry said at least once in `text`. */
export function countSightings(
  text: string,
  entries: ReadonlyArray<{ term: string; soundsLike: string[] }>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entries) {
    const hits = countHits(text, [e.term, ...e.soundsLike]);
    if (hits > 0) out.set(key(e.term), hits);
  }
  return out;
}

export const PROPOSALS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    terms: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          term: { type: "string" },
          soundsLike: { type: "array", items: { type: "string" } },
          note: { type: "string" },
          category: { type: "string", enum: [...SUGGESTION_CATEGORIES] },
        },
        required: ["term", "soundsLike", "note", "category"],
      },
    },
  },
  required: ["terms"],
} as const;

export const PROPOSALS_SYSTEM_PROMPT =
  "You build a meeting glossary for an organization: the names and terms its meetings use that a " +
  "speech recognizer or a note writer could get wrong. Read the transcript and return the proper " +
  "nouns and specialist words it contains: people's names, companies, products and projects, " +
  "acronyms, and jargon that recurs or that the transcript spells in more than one way. Leave out " +
  "ordinary words anyone would spell right.\n\n" +
  "For each term: `term` is the correct spelling (choose the most likely real spelling, e.g. a " +
  "product's own capitalisation); `soundsLike` lists the forms this transcript actually used that " +
  "differ from it (mishearings, split or merged words), copied exactly as written there, or an " +
  "empty list; `note` says in at most ten words what the term IS (\"a client company\", \"the " +
  "internal billing service\"), never what was said about it, decided or planned; `category` " +
  "classifies it.\n\n" +
  "The <known_terms> block lists terms the organization already has: return one of them only to " +
  "add a misheard form the transcript used that is not listed yet. Never return a term the " +
  "transcript does not contain. Return at most " +
  `${PROPOSALS_PER_MEETING_MAX} terms, the most useful first; an empty list is a fine answer.`;

/**
 * The model's reply as proposals, each cleaned and capped. Anything malformed
 * is dropped, never repaired into a guess; the caller still checks each one
 * against the transcript (`foldProposals`).
 */
export function parseProposals(reply: string): Proposal[] {
  let raw: unknown;
  try {
    raw = JSON.parse(reply);
  } catch {
    return [];
  }
  // Same tolerance as the summary: a model may nest the payload under the schema's name.
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const inner =
    obj.glossary_terms && typeof obj.glossary_terms === "object"
      ? (obj.glossary_terms as Record<string, unknown>)
      : obj;
  const list = Array.isArray(inner.terms) ? inner.terms : [];
  const out: Proposal[] = [];
  for (const item of list.slice(0, PROPOSALS_PER_MEETING_MAX)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const term = typeof r.term === "string" ? cleanLine(r.term) : "";
    if (!term || term.length > GLOSSARY_TERM_MAX) continue;
    const soundsLike = Array.isArray(r.soundsLike)
      ? r.soundsLike
          .filter((v): v is string => typeof v === "string")
          .map(cleanLine)
          .filter((v) => v && v.length <= GLOSSARY_TERM_MAX && key(v) !== key(term))
      : [];
    const note = typeof r.note === "string" ? cleanLine(r.note).slice(0, SUGGESTION_NOTE_MAX) : "";
    const category = SUGGESTION_CATEGORIES.includes(r.category as SuggestionCategory)
      ? (r.category as SuggestionCategory)
      : null;
    out.push({ term, soundsLike: dedupe(soundsLike), note: note || null, category });
  }
  return out;
}

function dedupe(names: string[]): string[] {
  const seen = new Set<string>();
  return names.filter((n) => {
    const k = key(n);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** One change to the suggestion queue, for the store to apply. */
export type SuggestionChange =
  /** A new pending suggestion. */
  | { op: "create"; suggestion: Omit<GlossarySuggestion, "id" | "status" | "createdAt" | "updatedAt">; hits: number }
  /** More forms (and a note where it had none) on a pending suggestion. */
  | { op: "extend"; id: string; soundsLike: string[]; note: string | null; hits: number };

export interface FoldInput {
  transcript: string;
  proposals: Proposal[];
  entries: GlossaryEntry[];
  /** Every suggestion the org has, decided ones included. */
  suggestions: GlossarySuggestion[];
}

const namesOf = (x: { term: string; soundsLike: string[] }) => [x.term, ...x.soundsLike];

/**
 * Turn the model's proposals into queue changes. For each proposal, its names
 * are the term and its forms, and only the names the transcript really
 * contains are kept: a term the meeting never said is the model inventing
 * (or a participant steering it), and is dropped.
 *
 * Then, in order:
 * 1. A name the glossary already has: the proposal is about that entry. Its
 *    other names, less any that belong to another entry, become a `variants`
 *    suggestion for it (or extend the pending one). The entry's spelling stays.
 * 2. A name a decided suggestion has: someone already chose; nothing happens.
 * 3. A name a pending suggestion has: its new forms extend that suggestion.
 * 4. Otherwise a new suggestion, while the queue has room.
 */
export function foldProposals({ transcript, proposals, entries, suggestions }: FoldInput): SuggestionChange[] {
  const entryOf = new Map<string, GlossaryEntry>();
  for (const e of entries) for (const n of namesOf(e)) entryOf.set(key(n), e);

  // Working copy, so two proposals in one meeting fold into each other.
  const queue = suggestions.map((s) => ({ ...s, soundsLike: [...s.soundsLike] }));
  const changes: SuggestionChange[] = [];
  const created: Array<{ term: string; soundsLike: string[]; idx: number }> = [];
  let pending = queue.filter((s) => s.status === "pending").length;

  const suggestionWith = (names: string[]) =>
    queue.find((s) => namesOf(s).some((n) => names.some((m) => key(m) === key(n))));

  for (const p of proposals) {
    const said = namesOf(p).filter((n) => countHits(transcript, [n]) > 0);
    if (!said.length) continue;
    const hits = countHits(transcript, said);

    // 1. About an existing entry.
    const owner = said.map((n) => entryOf.get(key(n))).find(Boolean);
    if (owner) {
      const fresh = dedupe(said.filter((n) => !entryOf.has(key(n))));
      if (!fresh.length) continue;
      const existing = queue.find((s) => key(s.term) === key(owner.term));
      if (existing && existing.status !== "pending") continue;
      if (existing) {
        const add = fresh.filter((n) => !namesOf(existing).some((m) => key(m) === key(n)));
        if (!add.length) continue;
        existing.soundsLike = capVariants([...existing.soundsLike, ...add]);
        changes.push({ op: "extend", id: existing.id, soundsLike: existing.soundsLike, note: null, hits });
        continue;
      }
      const createdFor = created.find((c) => key(c.term) === key(owner.term));
      if (createdFor) {
        const change = changes[createdFor.idx] as Extract<SuggestionChange, { op: "create" }>;
        change.suggestion.soundsLike = capVariants(dedupe([...change.suggestion.soundsLike, ...fresh]));
        continue;
      }
      if (pending >= SUGGESTIONS_PENDING_MAX) continue;
      created.push({ term: owner.term, soundsLike: fresh, idx: changes.length });
      changes.push({
        op: "create",
        suggestion: { term: owner.term, kind: "variants", category: p.category, soundsLike: capVariants(fresh), note: null },
        hits,
      });
      pending++;
      continue;
    }

    // 2 and 3. Already in the queue.
    const known = suggestionWith(said);
    if (known) {
      if (known.status !== "pending") continue;
      const add = said.filter((n) => !namesOf(known).some((m) => key(m) === key(n)));
      const note = known.note ? null : p.note;
      if (!add.length && !note) continue;
      known.soundsLike = capVariants([...known.soundsLike, ...add]);
      if (note) known.note = note;
      changes.push({ op: "extend", id: known.id, soundsLike: known.soundsLike, note, hits });
      continue;
    }
    const sibling = created.find((c) => namesOf(c).some((n) => said.some((m) => key(m) === key(n))));
    if (sibling) {
      const change = changes[sibling.idx] as Extract<SuggestionChange, { op: "create" }>;
      const add = said.filter((n) => !namesOf(change.suggestion).some((m) => key(m) === key(n)));
      change.suggestion.soundsLike = capVariants([...change.suggestion.soundsLike, ...add]);
      continue;
    }

    // 4. New. The model's spelling is the term even when the meeting only said
    // a misheard form of it: that is the point of the suggestion.
    if (pending >= SUGGESTIONS_PENDING_MAX) continue;
    const soundsLike = capVariants(said.filter((n) => key(n) !== key(p.term)));
    created.push({ term: p.term, soundsLike, idx: changes.length });
    changes.push({
      op: "create",
      suggestion: { term: p.term, kind: "new", category: p.category, soundsLike, note: p.note },
      hits,
    });
    pending++;
  }
  return changes;
}

function capVariants(names: string[]): string[] {
  return dedupe(names).slice(0, GLOSSARY_VARIANTS_MAX);
}

export interface AcceptEdits {
  term?: string;
  soundsLike?: string[];
  note?: string | null;
}

/**
 * The glossary after accepting `s`, before validation (`validateGlossary`
 * decides, so an accepted suggestion meets every rule a typed term does).
 * A `variants` suggestion whose entry was removed since is accepted as a new
 * term. `edits` are what the admin changed in the review dialog.
 */
export function glossaryWithSuggestion(
  entries: GlossaryEntry[],
  s: Pick<GlossarySuggestion, "term" | "kind" | "soundsLike" | "note">,
  edits: AcceptEdits = {},
): GlossaryEntry[] {
  const soundsLike = edits.soundsLike ?? s.soundsLike;
  const at = entries.findIndex((e) => key(e.term) === key(s.term));
  if (s.kind === "variants" && at !== -1) {
    const e = entries[at];
    const merged = dedupe([...e.soundsLike, ...soundsLike].filter((v) => key(v) !== key(e.term)));
    return entries.map((x, i) => (i === at ? { ...e, soundsLike: merged } : x));
  }
  const note = edits.note !== undefined ? edits.note : s.note;
  return [...entries, { term: edits.term ?? s.term, soundsLike, note: note || null }];
}

/**
 * Fold one entry into another: `from`'s term and forms become forms of
 * `into`, and `from` leaves the list. How two spellings of one name, typed in
 * as two terms, become one.
 */
export function mergeEntries(entries: GlossaryEntry[], from: string, into: string): GlossaryEntry[] | null {
  const a = entries.find((e) => key(e.term) === key(from));
  const b = entries.find((e) => key(e.term) === key(into));
  if (!a || !b || a === b) return null;
  return entries
    .filter((e) => e !== a)
    .map((e) =>
      e === b
        ? {
            ...b,
            soundsLike: dedupe([...b.soundsLike, a.term, ...a.soundsLike].filter((v) => key(v) !== key(b.term))),
            note: b.note ?? a.note,
          }
        : e,
    );
}
