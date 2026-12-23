import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { testimonials } from "@/lib/db/schema";
import { tellManagers } from "@/lib/notifications/tell";
import { holdsWordsOf } from "./check";
import type { TestimonialRow } from "./testimonials";
import { wordsOf } from "./testimonials";

/** It never names who was erased. */
export const ERASED_BELL = "A customer you erased was quoted: their words were taken down";

/**
 * Withdrawn words never stay on the website or go out in a post. In its own transaction: live pages that quote the
 * testimonial leave it out; pages that hold its words otherwise are named for a person; scheduled posts that hold
 * them come off the schedule, and waiting ones are refused at their release until edited; ready studio drafts lose
 * them.
 * Stopping is never held.
 */
export interface WithdrawnReach {
  hidden: string[];
  holding: string[];
  unscheduled: string[];
  waiting: string[];
  drafted: string[];
  /** Entries that held its words loosely. */
  archive: string[];
}

export async function withdrawnReach(tx: Tx, t: Pick<TestimonialRow, "id" | "wordsKey">, now: Date, opts: { erase?: boolean; archive?: boolean } = {}): Promise<WithdrawnReach> {
  const holds = (texts: string[]) => holdsWordsOf(texts.flatMap((x) => [...wordsOf(x), "\u0000"]), t.wordsKey);
  const { livePagesReach } = await import("@/lib/pages/quotes");
  const { postsHolding } = await import("@/lib/social/release");
  // A draft a person has not used yet is not on any page or calendar the bell names, so it loses the words with a note.
  const { forgetInDrafts } = await import("@/lib/studio/forget");
  await forgetInDrafts(tx, t.id, opts.erase || opts.archive ? "gone" : "withdrawn");
  const { archiveReach } = await import("@/lib/emails/archive");
  const pagesReach = await livePagesReach(tx, t.id, holds);
  const entries = await archiveReach(tx, t.id, holds);
  return { ...pagesReach, hidden: [...pagesReach.hidden, ...entries.hidden], archive: entries.archive, ...(await postsHolding(tx, holds, now, { erase: opts.erase })) };
}

export const ARCHIVED_BELL = "A quoted customer's contact was archived: their words were taken down";

/**
 * An erase or an archive does a withdrawal's work for every testimonial of the person, telling the managers what
 * changed, never who it was. An erase also makes a waiting post a draft again: nothing could find its words later.
 * Run before an erase's testimonials go.
 */
export async function contactReach(tx: Tx, contact: { id: string; normalizedEmail: string }, now: Date, kind: "erase" | "archive"): Promise<void> {
  const rows = await tx
    .select({ id: testimonials.id, wordsKey: testimonials.wordsKey })
    .from(testimonials)
    .where(or(eq(testimonials.contactId, contact.id), and(isNull(testimonials.contactId), sql`lower(${testimonials.speakerEmail}) = ${contact.normalizedEmail}`)));
  const all: WithdrawnReach = { hidden: [], holding: [], unscheduled: [], waiting: [], drafted: [], archive: [] };
  for (const t of rows) {
    const r = await withdrawnReach(tx, t, now, { erase: kind === "erase", archive: kind === "archive" });
    for (const k of Object.keys(all) as Array<keyof WithdrawnReach>) for (const name of r[k]) if (!all[k].includes(name)) all[k].push(name);
  }
  const body = reachWords(all);
  if (body) await tellManagers(tx, { topic: "feedback", tone: "warning", title: kind === "erase" ? ERASED_BELL : ARCHIVED_BELL, body, href: "/reviews" });
}

export const eraseReach = (tx: Tx, contact: { id: string; normalizedEmail: string }, now: Date) => contactReach(tx, contact, now, "erase");

const listed = (names: string[]) => {
  const quoted = names.map((n) => `"${n}"`);
  return quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
};

/** Null when it reached none. */
export function reachWords(r: WithdrawnReach): string | null {
  const parts: string[] = [];
  if (r.hidden.length) parts.push(`Their quote is hidden on ${listed(r.hidden)} from now on.`);
  if (r.holding.length) parts.push(`${listed(r.holding)} still ${r.holding.length === 1 ? "shows" : "show"} their words: change ${r.holding.length === 1 ? "it" : "them"}, or take ${r.holding.length === 1 ? "it" : "them"} down.`);
  if (r.unscheduled.length) parts.push(`${listed(r.unscheduled)} ${r.unscheduled.length === 1 ? "was" : "were"} taken off the schedule: edit ${r.unscheduled.length === 1 ? "it" : "them"}, then schedule again.`);
  if (r.waiting.length) parts.push(`${listed(r.waiting)} ${r.waiting.length === 1 ? "waits" : "wait"} for a person with their words, and cannot go until edited.`);
  if (r.archive.length) parts.push(`${listed(r.archive)} ${r.archive.length === 1 ? "was" : "were"} taken out of the public archive: ${r.archive.length === 1 ? "it holds" : "they hold"} their words.`);
  if (r.drafted.length) parts.push(`${listed(r.drafted)} waited for a person with their words, and ${r.drafted.length === 1 ? "is a draft" : "are drafts"} again: edit ${r.drafted.length === 1 ? "it" : "them"} before ${r.drafted.length === 1 ? "it goes" : "they go"}.`);
  return parts.length ? parts.join(" ") : null;
}
