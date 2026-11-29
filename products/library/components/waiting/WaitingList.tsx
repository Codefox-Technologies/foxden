"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { decideWaitingAction } from "@/app/(app)/inbox/waiting-actions";
import type { WaitingKind } from "@/lib/waiting/read";
import { BulkPick, BulkScope } from "@/components/bulk/Bulk";
import { ExactTitle } from "@/components/LocalTime";
import { StateChip } from "@/components/StateChip";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { PickAll, useBulkSelect } from "@/packages/brand/react/Selection";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import styles from "./waiting.module.css";

/** One item as the list draws it (lib/waiting/read.ts `WaitingItem`, with its times already in words). */
export interface WaitingRow {
  kind: WaitingKind;
  id: string;
  title: string;
  href: string;
  kindLabel: string;
  /** The other page a mark or a merge names, by title. */
  other: string | null;
  by: { name: string; ai: boolean };
  reason: string | null;
  since: string;
  ago: string;
  waited: string;
  overdue: boolean;
  changes: Array<{ number: number; hash: string }>;
  /** It holds what looks like a credential: its review warns first, so it is accepted there, never from here. */
  credentialFlagged: boolean;
  /** A suggestion made on an older version: the version it was made on and the page's now (its review first). */
  moved: { from: number; to: number } | null;
  oneStep: boolean;
}

export interface WaitingGroup {
  slug: string;
  name: string;
  summary: string;
  total: number;
  rows: WaitingRow[];
}

const refOf = (r: WaitingRow) => ({ kind: r.kind, id: r.id, ...(r.kind === "suggestion" ? { changes: r.changes } : {}) });
const key = (r: WaitingRow) => `${r.kind}:${r.id}`;
/**
 * What a confirm says, written for what is chosen (one sentence covered every kind at once, so turning
 * down one person's suggestion spoke of suggested pages and the gardener too).
 */
const kindsOf = (list: WaitingRow[]) => new Set(list.map((r) => r.kind));
function turnDownTitle(list: WaitingRow[]): string {
  if (list.length !== 1) return `Turn down ${list.length} chosen?`;
  const r = list[0]!;
  if (r.kind === "suggestion") return `Turn down ${r.by.name}'s suggestion on ${r.title}?`;
  if (r.kind === "page") return `Turn down the suggested page ${r.title}?`;
  return `Turn down the gardener's suggestion on ${r.title}?`;
}
function turnDownWords(list: WaitingRow[]): string {
  const kinds = kindsOf(list);
  const one = list.length === 1;
  return [
    kinds.has("suggestion") ? (one ? "The page does not change." : "No page changes.") : "",
    kinds.has("page") ? (one ? "The page is not made." : "No suggested page is made.") : "",
    kinds.has("mark") || kinds.has("merge") ? (one ? "The gardener does not suggest it again." : "The gardener does not suggest those again.") : "",
  ].filter(Boolean).join(" ");
}
function acceptWords(list: WaitingRow[], left: number): string {
  const kinds = kindsOf(list);
  const one = list.length === 1;
  return [
    kinds.has("suggestion") ? (one ? "Every waiting change of the suggestion is made." : "Every waiting change of each suggestion is made.") : "",
    kinds.has("page") ? (one ? "The suggested page is made in its space." : "Each suggested page is made in its space.") : "",
    kinds.has("mark") ? (one ? "The file is marked as another format of its doc." : "Each file is marked as another format of its doc.") : "",
    left ? `${left} chosen cannot be accepted from here and ${left === 1 ? "is" : "are"} left as ${left === 1 ? "it is" : "they are"}.` : "",
    kinds.has("suggestion") ? "A suggestion that conflicts with the page's edits since is left for its review." : "",
  ].filter(Boolean).join(" ");
}

/**
 * Waiting for you (H10): what waits for this person to review, by space, each a row
 * saying what it is, who proposed it, when, why and how long it has waited, with Accept, Turn down and
 * its review. A space's items are the rows of one card (owner: a card each made three things a screenful),
 * each with one filled button: Accept where one step is safe, else its review. A chosen set is accepted or turned down
 * together from the library's bulk bar (Library's `BulkScope`), after its confirm. A local composition of library
 * parts: the record list (`ListItem`) keeps a row to one line, which would hide the reason on a phone, so a row is
 * laid out here, and the one stylesheet only lays it out. Every action goes to the server
 * (app/(app)/inbox/waiting-actions.ts), which acts through each item's own screen's function, a large set in turns of
 * `max`; this only draws, and refreshes from the server after.
 */
export function WaitingList({ groups, max, level = 3 }: { groups: WaitingGroup[]; /** The most one request decides (lib/waiting/decide.ts `DECIDE_MAX`). */ max: number; /** The heading level of a space's label: 3 under a section's own h2 (Home, the Inbox's first part), 2 where the list is the screen. */ level?: 2 | 3 }) {
  const SpaceHeading = level === 2 ? "h2" : "h3";
  const RowHeading = level === 2 ? "h3" : "h4";
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const rows = groups.flatMap((g) => g.rows);
  const selection = useBulkSelect(rows.map(key));
  const picked = rows.filter((r) => selection.has(key(r)));
  const acceptable = picked.filter((r) => r.oneStep);

  /** Decides `list` in turns, then says what went and why each other did not. */
  const decide = async (decision: "accept" | "reject", list: WaitingRow[]) => {
    const results: NonNullable<Awaited<ReturnType<typeof decideWaitingAction>>["results"]> = [];
    for (let i = 0; i < list.length; i += max) {
      const failed = decision === "accept" ? "Not accepted" : "Not turned down";
      let r;
      try {
        r = await decideWaitingAction(decision, list.slice(i, i + max).map(refOf));
      } catch (error) {
        // Said here, not thrown: a row's own button has no bar to catch it. What went before still counts below.
        toastError(failed, error);
        break;
      }
      if (!r.results) {
        toastError(failed, new Error(r.error ?? "Could not do that."));
        break;
      }
      results.push(...r.results);
    }
    const done = results.filter((x) => x.ok);
    if (done.length) toast(list.length === 1 ? done[0]!.words : `${decision === "accept" ? "Accepted" : "Turned down"} ${done.length} of ${list.length}.`, { tone: "success" });
    // One toast for what was refused, however many: the first's reason and a way to it; the rest stay in the list.
    const refused = results.filter((x) => !x.ok);
    if (refused.length) {
      const first = refused[0]!;
      const row = list.find((l) => l.kind === first.kind && l.id === first.id);
      const href = first.href ?? row?.href;
      const words = refused.length === 1 ? `${row?.title ?? "One item"}: ${first.words}` : `${refused.length} were not ${decision === "accept" ? "accepted" : "turned down"} and stay in the list. The first, ${row?.title ?? "one item"}: ${first.words}`;
      toast(words, { tone: "danger", ...(href ? { action: { label: "Open it", onClick: () => router.push(href) } } : {}) });
    }
    selection.clear();
    router.refresh();
  };

  const turnDown = async (r: WaitingRow) => {
    if (await confirm({ title: turnDownTitle([r]), message: turnDownWords([r]), confirmLabel: "Turn down", tone: "danger" })) start(() => decide("reject", [r]));
  };

  const left = picked.length - acceptable.length;
  return (
    <BulkScope
      selection={selection}
      label="The chosen items"
      actions={[
        {
          label: "Accept chosen",
          disabled: acceptable.length === 0,
          confirm: {
            title: `Accept ${acceptable.length} chosen?`,
            message: acceptWords(acceptable, left),
            confirmLabel: "Accept",
          },
          onAction: () => decide("accept", acceptable),
        },
        {
          label: "Turn down chosen",
          destructive: true,
          confirm: { title: turnDownTitle(picked), message: turnDownWords(picked), confirmLabel: "Turn down", tone: "danger" },
          onAction: () => decide("reject", picked),
        },
      ]}
    >
      {/* Choosing several is worth a row only when there are several. */}
      {rows.length > 1 && (
        <div className={styles.all}>
          <span className="lib-pick-solo">
            <PickAll aria-label="Choose all listed" />
          </span>
          <span className="fx-hint" aria-hidden="true">
            Choose all, to accept or turn down together
          </span>
        </div>
      )}
      <div className={styles.groups}>
        {groups.map((g) => (
          <section key={g.slug} aria-label={g.name}>
            {/* The space, as a quiet label over its card: the rows say what each thing is. */}
            <div className={styles.space}>
              <SpaceHeading>
                <Link href={`/s/${g.slug}`}>{g.name}</Link>
              </SpaceHeading>
              <span className="fx-count" aria-label={g.summary}>{g.total}</span>
              {g.total > g.rows.length && (
                <Link className="lib-card-link" href={`/inbox?view=waiting&space=${encodeURIComponent(g.slug)}`}>
                  See all {g.total}
                </Link>
              )}
            </div>
            <ul className={`fx-card ${styles.items}`} aria-label={g.name}>
              {g.rows.map((r) => {
                const review = r.kind === "suggestion" ? "Review" : "Open";
                return (
                  <li key={key(r)} className={styles.item}>
                    <BulkPick id={key(r)} name={r.title} solo />
                    {/* What it is, who asked and when; then what it would change, in words: the line a person decides by. */}
                    <div className={styles.what}>
                      <RowHeading className={styles.title}>
                        <Link href={r.href}>{r.title}</Link>
                      </RowHeading>
                      <p className={styles.from}>
                        {r.other ? `${r.kind === "mark" ? "Another format of" : "Merge into"} ${r.other}. ` : ""}
                        {r.kindLabel} from {r.by.name}
                        {/* Made with AI, said of the suggestion: "(an AI)" after the name read as if the person were one. */}
                        {r.by.ai ? ", made with AI" : ""}, <ExactTitle at={r.since}>{r.ago}</ExactTitle>
                      </p>
                      {r.reason && <p className={styles.change}>{r.reason}</p>}
                      {(r.overdue || r.credentialFlagged) && (
                        <p className="lib-row">
                          {r.credentialFlagged && <StateChip state="danger">Holds a credential</StateChip>}
                          {r.overdue && <StateChip state="attention">{`Waiting long, ${r.waited}`}</StateChip>}
                        </p>
                      )}
                      {r.kind === "suggestion" && r.changes.length > 1 && !r.moved && <p className="fx-hint">{`${r.changes.length} changes${r.oneStep ? ". Accept takes them all." : "."}`}</p>}
                      {r.kind === "suggestion" && r.moved && <p className="fx-hint">The page has changed since this was suggested, so review it before you accept.</p>}
                      {r.credentialFlagged && <p className="fx-hint">Review it: its review shows where the credential is before anything is accepted.</p>}
                      {r.kind === "merge" && <p className="fx-hint">A merge is made by your agent with merge_pages, where AI edits save at once. Once merged, this leaves the list.</p>}
                    </div>
                    {/* One filled button a row: Accept where one step is safe, else its review. */}
                    <div className={styles.actions}>
                      {r.oneStep && (
                        <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={pending} aria-label={`Accept ${r.title}`} onClick={() => start(() => decide("accept", [r]))}>
                          Accept
                        </button>
                      )}
                      <button type="button" className="fx-btn fx-btn-sm" disabled={pending} aria-label={`Turn down ${r.title}`} onClick={() => turnDown(r)}>
                        Turn down
                      </button>
                      <Link className={`fx-btn fx-btn-sm ${r.oneStep ? "fx-btn-ghost" : "fx-btn-primary"}`} href={r.href} aria-label={`${review} ${r.title}`}>
                        {review}
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </BulkScope>
  );
}
