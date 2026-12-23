import "server-only";
import { aiConfigured } from "./anthropic";
import { aiReady } from "./admin-llm";
import { AI_NOT_CONNECTED, AI_NOT_READY } from "./ai-error-messages";
import { GLOSSARY_MAX_ENTRIES, validateGlossary, type GlossaryEntry } from "./glossary";
import { getGlossary, setGlossary } from "./glossary-store";
import { glossaryWithAll, glossaryWithSuggestion, type AcceptEdits, type GlossarySuggestion } from "./glossary-learn";
import {
  decideSuggestion,
  getSuggestion,
  listSuggestions,
  scansInFlight,
  statsFor,
  type TermStats,
} from "./glossary-suggestions";
import { publish } from "./live";

/** Each caller does its own sign-in and admin check first: nothing here decides who may ask. */

const NO_STATS: TermStats = { meetings: 0, hits: 0, lastSeenAt: null };

interface TermView extends GlossaryEntry {
  stats: TermStats;
}

interface SuggestionView extends GlossarySuggestion {
  stats: TermStats;
}

export interface GlossaryView {
  entries: TermView[];
  /** Only for an admin. */
  suggestions: SuggestionView[];
  updatedAt: string | null;
  updatedBy: string | null;
  ai: { on: boolean; words: string | null };
  learning: number;
}

export async function glossaryView(orgId: string, admin: boolean): Promise<GlossaryView> {
  const stored = await getGlossary(orgId);
  const all = admin ? await listSuggestions(orgId) : [];
  const queue = all.filter((s) => s.status === "pending");
  const stats = await statsFor(orgId, [...stored.entries, ...queue]);
  const statOf = (term: string) => stats.get(term.toLowerCase()) ?? NO_STATS;
  // The scan reads on the `fast` tier: with no key in Codefox Admin it would fail with 503.
  const connected = aiConfigured();
  const on = connected && (await aiReady("fast"));
  return {
    entries: stored.entries.map((e) => ({ ...e, stats: statOf(e.term) })),
    suggestions: queue.map((s) => ({ ...s, stats: statOf(s.term) })),
    updatedAt: stored.updatedAt,
    updatedBy: stored.updatedBy,
    ai: { on, words: on ? null : connected ? AI_NOT_READY : AI_NOT_CONNECTED },
    learning: admin ? await scansInFlight(orgId) : 0,
  };
}

export type ReviewAction = "accept" | "dismiss";

export type ReviewResult =
  | { ok: true; suggestion: GlossarySuggestion; entries: GlossaryEntry[] }
  | { ok: false; status: 400 | 404 | 409; error: string };

/**
 * Accepting goes through `validateGlossary` and `setGlossary`, so a suggestion can never add a term the page
 * would refuse.
 */
export async function reviewSuggestion(
  orgId: string,
  id: string,
  action: ReviewAction,
  by: string,
  edits: AcceptEdits = {},
): Promise<ReviewResult> {
  const s = await getSuggestion(orgId, id);
  if (!s) return { ok: false, status: 404, error: "No such suggestion. Read the glossary again for current ids." };
  const current = (await getGlossary(orgId)).entries;

  if (s.status !== "pending") {
    return { ok: false, status: 409, error: `This suggestion was already ${s.status}.` };
  }
  if (action === "dismiss") {
    await decideSuggestion(orgId, s, "dismissed", by);
    publish(orgId, { topic: "glossary" });
    return { ok: true, suggestion: { ...s, status: "dismissed" }, entries: current };
  }

  const result = validateGlossary(glossaryWithSuggestion(current, s, edits));
  if (!result.ok) return { ok: false, status: 400, error: result.error };
  await setGlossary(orgId, result.value, by);
  await decideSuggestion(orgId, s, "accepted", by);
  publish(orgId, { topic: "glossary" });
  return { ok: true, suggestion: { ...s, status: "accepted" }, entries: result.value };
}

export type ReviewAllResult = { ok: true; decided: number; left: number } | { ok: false; status: 409; error: string };

/**
 * Decides every pending suggestion among `ids`, the ones the person saw, with one save. One that cannot be added
 * stays in the queue for a person to look at. `forms` also takes the misheard forms, which rewrite transcripts.
 */
export async function reviewAllSuggestions(orgId: string, ids: string[], action: ReviewAction, by: string, forms = false): Promise<ReviewAllResult> {
  const asked = new Set(ids);
  const queue = (await listSuggestions(orgId)).filter((s) => s.status === "pending" && asked.has(s.id));
  let decided = queue;
  if (action === "accept") {
    const current = (await getGlossary(orgId)).entries;
    const { entries, added } = glossaryWithAll(current, queue, forms);
    if (!added.length && queue.length && current.length >= GLOSSARY_MAX_ENTRIES) {
      return { ok: false, status: 409, error: `A glossary holds at most ${GLOSSARY_MAX_ENTRIES} terms. Remove one to add another.` };
    }
    if (added.length) await setGlossary(orgId, entries, by);
    decided = added;
  }
  for (const s of decided) await decideSuggestion(orgId, s, action === "accept" ? "accepted" : "dismissed", by);
  if (decided.length) publish(orgId, { topic: "glossary" });
  return { ok: true, decided: decided.length, left: queue.length - decided.length };
}
