import { formatRelativeTime } from "@codefox/shared/format";
import type { Waiting, WaitingItem } from "@/lib/waiting/read";
import { countWords, daysWords, KIND_WORDS } from "@/lib/waiting/words";
import type { WaitingGroup, WaitingRow } from "./WaitingList";

const rowOf = (i: WaitingItem): WaitingRow => ({
  kind: i.kind,
  id: i.id,
  title: i.title,
  href: i.href,
  kindLabel: KIND_WORDS[i.kind].chip,
  by: { name: i.by.name, ai: i.fromAi },
  reason: i.reason,
  since: i.since.toISOString(),
  ago: formatRelativeTime(i.since, { dateAfterDays: 7 }),
  waited: daysWords(i.days),
  overdue: i.overdue,
  changes: i.changes,
  credentialFlagged: i.credentialFlagged,
  moved: i.moved,
  oneStep: i.oneStep,
});

/** What waits, as Home's list draws it: a group per space, in the reader's order. */
export const waitingGroups = (w: Waiting): WaitingGroup[] =>
  w.spaces
    .map((s) => ({ slug: s.slug, name: s.name, summary: `${countWords(s.counts)} waiting`, total: s.total, rows: w.items.filter((i) => i.space.id === s.id).map(rowOf) }))
    .filter((g) => g.rows.length);
