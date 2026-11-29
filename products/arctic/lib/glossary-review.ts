import "server-only";
import { getMeeting } from "./db";
import { aiConfigured } from "./anthropic";
import { aiReady } from "./admin-llm";
import { AI_NOT_CONNECTED, AI_NOT_READY } from "./ai-error-messages";
import { validateGlossary, type GlossaryEntry } from "./glossary";
import { getGlossary, setGlossary } from "./glossary-store";
import { glossaryWithSuggestion, type AcceptEdits, type GlossarySuggestion } from "./glossary-learn";
import {
  decideSuggestion,
  getSuggestion,
  listSuggestions,
  scansInFlight,
  sightingsFor,
  statsFor,
  type TermStats,
} from "./glossary-suggestions";
import { publish } from "./live";
import type { Role } from "@codefox/shared/access";

/**
 * What the settings page and the MCP tools both say about the glossary, and
 * the one place a suggestion is accepted or dismissed. Each caller does its
 * own authentication and admin check first; nothing here decides who may ask.
 */

const NO_STATS: TermStats = { meetings: 0, hits: 0, lastSeenAt: null };

export interface TermView extends GlossaryEntry {
  stats: TermStats;
}

export interface SuggestionView extends GlossarySuggestion {
  stats: TermStats;
}

export interface GlossaryView {
  entries: TermView[];
  /** Pending first, then dismissed; only for an admin (a member sees the glossary, not the queue). */
  suggestions: SuggestionView[];
  updatedAt: string | null;
  updatedBy: string | null;
  ai: { on: boolean; words: string | null };
  /** Meetings waiting for (or in) a scan. */
  learning: number;
}

export async function glossaryView(orgId: string, admin: boolean): Promise<GlossaryView> {
  const stored = await getGlossary(orgId);
  const all = admin ? await listSuggestions(orgId) : [];
  const queue = all.filter((s) => s.status === "pending" || s.status === "dismissed");
  const stats = await statsFor(orgId, [...stored.entries, ...queue]);
  const statOf = (term: string) => stats.get(term.toLowerCase()) ?? NO_STATS;
  // The scan reads on the `fast` tier; connected with no key in Codefox Admin
  // would 503 it, so "Read recent meetings" waits until the gateway would serve.
  const connected = aiConfigured();
  const on = connected && (await aiReady("fast"));
  return {
    entries: stored.entries.map((e) => ({ ...e, stats: statOf(e.term) })),
    suggestions: queue
      .map((s) => ({ ...s, stats: statOf(s.term) }))
      .sort((a, b) => (a.status === b.status ? 0 : a.status === "pending" ? -1 : 1)),
    updatedAt: stored.updatedAt,
    updatedBy: stored.updatedBy,
    ai: { on, words: on ? null : connected ? AI_NOT_READY : AI_NOT_CONNECTED },
    learning: admin ? await scansInFlight(orgId) : 0,
  };
}

export type ReviewAction = "accept" | "dismiss" | "restore";

export type ReviewResult =
  | { ok: true; suggestion: GlossarySuggestion; entries: GlossaryEntry[] }
  | { ok: false; status: 400 | 404 | 409; error: string };

/**
 * Accept, dismiss or restore one suggestion. Accepting writes the glossary
 * through `validateGlossary` and `setGlossary`, the same as a save from the
 * page, so a suggestion can never put in a term the page would refuse.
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

  if (action === "restore") {
    if (s.status !== "dismissed") return { ok: false, status: 409, error: "Only a dismissed suggestion can be restored." };
    await decideSuggestion(orgId, s, "pending", by);
    publish(orgId, { topic: "glossary" });
    return { ok: true, suggestion: { ...s, status: "pending" }, entries: current };
  }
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

export interface TermSource {
  meetingId: string;
  title: string;
  hits: number;
  seenAt: string;
}

export interface Viewer {
  orgId: string;
  userId: string;
  email: string;
  role: Role;
}

/**
 * The meetings a term was said in, newest first, limited to the ones this
 * viewer may open: a private meeting's title is not the glossary's to show.
 * `hidden` counts the rest, so the total still adds up.
 */
export async function termSources(
  viewer: Viewer,
  names: string[],
  limit = 10,
): Promise<{ sources: TermSource[]; hidden: number }> {
  const sightings = await sightingsFor(viewer.orgId, names, 50);
  const sources: TermSource[] = [];
  let hidden = 0;
  for (const s of sightings) {
    const m =
      sources.length < limit
        ? await getMeeting(s.meetingId, viewer.orgId, viewer.userId, viewer.email, viewer.role)
        : null;
    if (m) sources.push({ meetingId: m.id, title: m.title, hits: s.hits, seenAt: s.seenAt });
    else if (sources.length < limit) hidden++;
  }
  return { sources, hidden };
}
