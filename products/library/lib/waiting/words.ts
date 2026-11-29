/**
 * The words of what waits (H10): the list's, the space's line's and the summary's. Plain en-GB, short. The summary's
 * inbox entry names no space, no page and no number, because an entry is kept for weeks and its person may lose a space
 * meanwhile; its mail, at once or in the digest, is written when it is sent, from what the person is asked to review
 * then (`liveSummary`), so a title in a mail is always one they may read and a count is always today's.
 */
import type { DbOrTx } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { waitingFor, type WaitingKind } from "./read";

/** The kind as a list's chip and a filter's facet say it. */
export const KIND_WORDS: Record<WaitingKind, { one: string; many: string; label: string; chip: string }> = {
  suggestion: { one: "suggestion", many: "suggestions", label: "Suggestions", chip: "Suggestion" },
  page: { one: "suggested page", many: "suggested pages", label: "Suggested pages", chip: "Suggested page" },
  mark: { one: "file to mark", many: "files to mark", label: "Files to mark", chip: "Another format" },
  merge: { one: "page to merge", many: "pages to merge", label: "Pages to merge", chip: "Same title" },
};

const plural = (n: number, kind: WaitingKind) => `${n === 1 ? "a" : n} ${n === 1 ? KIND_WORDS[kind].one : KIND_WORDS[kind].many}`;
const and = (parts: string[]) => (parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

/** "3 suggestions, a proposed page and 2 files to mark". */
export function countWords(counts: Record<WaitingKind, number>): string {
  return and((Object.keys(KIND_WORDS) as WaitingKind[]).filter((k) => counts[k] > 0).map((k) => plural(counts[k], k)));
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "3 suggestions and a file to mark wait for you", "A proposed page waits for you". */
export const waitsForYou = (counts: Record<WaitingKind, number>, total: number) => `${capital(countWords(counts))} ${total === 1 ? "waits" : "wait"} for you`;
export const daysWords = (days: number) => (days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`);

/** Where the list is, filtered to one space when given. */
export const waitingHref = (space?: string) => `/inbox?view=waiting${space ? `&space=${encodeURIComponent(space)}` : ""}`;

/**
 * The summary's inbox entry: no name and no number, because an entry is kept for weeks while what waits changes by
 * the hour and its person may lose a space; it opens the list, and its mail is written when it is sent (`liveSummary`).
 */
export function summaryNotice(): { title: string; body: string } {
  return { title: "Things wait for you to review", body: "Open Waiting for you to see what waits now, and accept or turn each down." };
}

/** The oldest few listed in a summary's mail. */
export const SUMMARY_OLDEST = 3;

/**
 * The summary mail's title: "3 suggestions and a proposed page wait for you to review", or with `atLeast` (a kind had more
 * than one read lists before `review_asks` was applied) "At least 200 suggestions wait...".
 */
export function summaryTitle(counts: Record<WaitingKind, number>, total: number, atLeast = false): string {
  const words = countWords(counts);
  return `${atLeast ? `At least ${words}` : capital(words)} ${total === 1 && !atLeast ? "waits" : "wait"} for you to review`;
}

export interface LiveSummary {
  title: string;
  /** One line per space: "Team space: 3 suggestions and a proposed page", linked to the list filtered to it. */
  spaces: Array<{ line: string; href: string }>;
  /** The oldest few: "Q4 pricing plan, a suggestion, waiting 9 days", each linked to its review. */
  oldest: Array<{ line: string; href: string }>;
  total: number;
}

/** The summary as its mail says it now, from what this person may open now; null when nothing waits. */
export async function liveSummary(db: DbOrTx, viewer: Viewer, now = new Date()): Promise<LiveSummary | null> {
  const w = await waitingFor(db, viewer, { limit: SUMMARY_OLDEST, now, asked: true });
  if (!w.total) return null;
  const counts = { suggestion: 0, page: 0, mark: 0, merge: 0 } as Record<WaitingKind, number>;
  for (const s of w.spaces) for (const k of Object.keys(counts) as WaitingKind[]) counts[k] += s.counts[k];
  return {
    title: summaryTitle(counts, w.total, w.atLeast),
    spaces: w.spaces.map((s) => ({ line: `${s.name}: ${w.atLeast ? "at least " : ""}${countWords(s.counts)}`, href: waitingHref(s.slug) })),
    oldest: w.items.map((i) => ({ line: `${i.title}, ${KIND_WORDS[i.kind].one}, waiting ${daysWords(i.days)}${i.overdue ? " (waiting long)" : ""}`, href: i.href })),
    total: w.total,
  };
}
