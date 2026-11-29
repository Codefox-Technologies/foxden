import { formatRelativeTime } from "@codefox/shared/format";
import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { DECIDE_MAX } from "@/lib/waiting/decide";
import { waitingFor, type WaitingItem, type WaitingKind } from "@/lib/waiting/read";
import { countWords, daysWords, KIND_WORDS } from "@/lib/waiting/words";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FilterMenu } from "@/packages/brand/react/Filter";
import { WaitingList, type WaitingGroup, type WaitingRow } from "./WaitingList";

export const rowOf = (i: WaitingItem): WaitingRow => ({
  kind: i.kind,
  id: i.id,
  title: i.title,
  href: i.href,
  kindLabel: KIND_WORDS[i.kind].chip,
  other: i.other?.title ?? null,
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

/**
 * The Inbox's Waiting for you view (H10): what waits for this person to review, filtered by space
 * and by kind (a GET form, so the filters are the address and a space's line can link to its own), read through
 * lib/waiting/read.ts' rights. Drawn by the server; the list's actions are WaitingList's.
 */
export async function WaitingView({ viewer, space, kind, bare = false, alsoWaiting = false }: { viewer: Viewer; space: string | null; kind: WaitingKind | null; /** The list alone, under a heading of its page's own: no filter and no closing line (Inbox's first section). */ bare?: boolean; /** Something else waits beside this list (a request to edit), so an empty list says nothing rather than "Nothing waits for you". */ alsoWaiting?: boolean }) {
  const db = getDb();
  const everything = await waitingFor(db, viewer, { limit: 0 });
  const w = space || kind ? await waitingFor(db, viewer, { space: space ?? undefined, kinds: kind ? [kind] : undefined }) : await waitingFor(db, viewer);
  const groups: WaitingGroup[] = w.spaces.map((s) => ({ slug: s.slug, name: s.name, summary: `${countWords(s.counts)} waiting`, total: s.total, rows: w.items.filter((i) => i.space.id === s.id).map(rowOf) }));
  // A filter that finds nothing says so; with nothing waiting at all, there is no filter to clear.
  const filtered = !!(space || kind) && everything.total > 0;
  return (
    <section className={bare ? undefined : "lib-section"} aria-label="Waiting for you">
      {everything.total > 0 && !bare && (
        <form action="/inbox" role="search" aria-label="Filter what waits for you">
          <input type="hidden" name="view" value="waiting" />
          <FilterMenu
            submitOnChange
            facets={[
              { name: "space", label: "Space", anyLabel: "Every space", options: everything.spaces.map((s) => ({ value: s.slug, label: s.name, hint: String(s.total) })) },
              {
                name: "kind",
                label: "Kind",
                anyLabel: "Every kind",
                options: (Object.keys(KIND_WORDS) as WaitingKind[])
                  .filter((k) => everything.spaces.some((s) => s.counts[k] > 0))
                  .map((k) => ({ value: k, label: KIND_WORDS[k].label, hint: String(everything.spaces.reduce((n, s) => n + s.counts[k], 0)) })),
              },
            ]}
            defaultValue={{ space: space ?? "", kind: kind ?? "" }}
          />
        </form>
      )}
      {groups.length ? (
        <WaitingList groups={groups} max={DECIDE_MAX} level={bare ? 3 : 2} />
      ) : alsoWaiting ? null : (
        <EmptyState
          filtered={filtered}
          title={filtered ? "Nothing like that waits for you" : "Nothing waits for you"}
          hint={
            filtered
              ? "Clear the filter to see everything waiting for you."
              : "Suggestions on pages you edit, pages suggested in your spaces and the gardener's suggestions wait here for you to accept or turn down."
          }
        />
      )}
      {!bare && <p className="fx-hint">Marked as waiting long after {w.overdueDays} {w.overdueDays === 1 ? "day" : "days"}. Nothing here is turned down by itself.</p>}
    </section>
  );
}
