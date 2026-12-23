/** The summary names no space and no page: a notice is kept for weeks, and its person may lose a space. */
import type { WaitingKind } from "./read";

export const KIND_WORDS: Record<WaitingKind, { one: string; many: string; label: string; chip: string }> = {
  suggestion: { one: "suggestion", many: "suggestions", label: "Suggestions", chip: "Suggestion" },
  page: { one: "suggested page", many: "suggested pages", label: "Suggested pages", chip: "Suggested page" },
};

const plural = (n: number, kind: WaitingKind) => `${n === 1 ? "a" : n} ${n === 1 ? KIND_WORDS[kind].one : KIND_WORDS[kind].many}`;
const and = (parts: string[]) => (parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

/** "3 suggestions and a suggested page". */
export function countWords(counts: Record<WaitingKind, number>): string {
  return and((Object.keys(KIND_WORDS) as WaitingKind[]).filter((k) => counts[k] > 0).map((k) => plural(counts[k], k)));
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const daysWords = (days: number) => (days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`);

export const WAITING_HREF = "/#home-waiting";

export function summaryTitle(counts: Record<WaitingKind, number>, total: number, atLeast = false): string {
  const words = countWords(counts);
  return `${atLeast ? `At least ${words}` : capital(words)} ${total === 1 && !atLeast ? "waits" : "wait"} for you to review`;
}
