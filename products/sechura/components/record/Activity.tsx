"use client";

import { attempt } from "@/lib/ui/attempt";
import { EmptyState } from "@/packages/brand/react/feedback";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import type { ActivityEntry } from "@/lib/core/card/history";
import type { RecordDecision } from "@/lib/core/approvals/read";
import type { FieldDef, Id } from "@/lib/core/types";
import type { UpdateView } from "@/lib/core/card/updates";
import type { RecordCardData } from "@/lib/ui/record-card";
import { isLinkField } from "@/lib/ui/field-kinds";
import { FieldValue } from "@/components/fields/FieldValue";
import { AgentTag, Face } from "@/components/people/Who";
import { formatDateTime, formatDuration, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { FromClient } from "./Updates";
import { FieldIcon } from "./field-icons";
import { loadOlderActivityAction } from "@/app/(work)/records/card-actions";
import { toast } from "@/packages/brand/react/Toaster";
import { FromApp } from "@/packages/brand/react/OtherApp";

/** What the reader can't see never arrives (lib/core/card/history.ts), so there is nothing to hide here. */
export const VERB: Record<ActivityEntry["kind"], string> = {
  created: "created this", updated: "changed", stage_changed: "moved the stage", moved_board: "moved it to another board",
  archived: "archived this", restored: "restored this", linked: "linked", unlinked: "unlinked", reparented: "changed the parent",
  commented: "commented", converted: "converted a field", time_logged: "logged time", comment_changed: "changed an update",
  reordered: "moved it in the board's order",
};
export const UPDATE_VERB: Record<NonNullable<ActivityEntry["update"]>["action"], string> = {
  edited: "edited an update", deleted: "deleted an update", ticked: "ticked a checklist item", pinned: "pinned an update", unpinned: "unpinned an update",
};

type Filter = "all" | "changes" | "updates" | "other";
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" }, { id: "changes", label: "Field changes" }, { id: "updates", label: "Updates" }, { id: "other", label: "Other" },
];
const kindOf = (e: ActivityEntry): Exclude<Filter, "all"> =>
  e.kind === "updated" || e.kind === "stage_changed" || e.kind === "converted" || e.kind === "linked" || e.kind === "unlinked" ? "changes"
    : e.kind === "commented" || e.kind === "comment_changed" ? "updates" : "other";

export function Activity({ entries: newest, decisions = [], nextBefore = null, data, updates }: {
  entries: ActivityEntry[];
  decisions?: RecordDecision[];
  /** Where the older entries start; null when there are none. */
  nextBefore?: number | null;
  data: RecordCardData; updates: Map<Id, UpdateView>;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  // Older pages, loaded on "Show older activity". Kept only while the newest page is the one they follow:
  // a live change shifts that page, and an older page fetched against the old one could leave a gap.
  const [more, setMore] = useState<{ after: number | null; entries: ActivityEntry[]; next: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const older = more && more.after === nextBefore ? more : null;
  const entries = older ? [...newest, ...older.entries] : newest;
  const next = older ? older.next : nextBefore;
  async function showOlder() {
    if (next === null) return;
    setBusy(true);
    const res = await attempt(loadOlderActivityAction({ recordId: data.record.id, before: next }));
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "Older activity didn't load.", { tone: "danger" });
    setMore({ after: nextBefore, entries: [...(older?.entries ?? []), ...res.data.entries], next: res.data.nextBefore });
  }
  if (!entries.length) return <EmptyState bare headingLevel={3} title="No activity yet" hint="Every change to this record shows here." />;
  // A decision sits among the entries by its time; one older than what is loaded waits for its page.
  const oldest = next === null ? 0 : new Date(entries.at(-1)!.at).getTime();
  const decided = decisions.filter((d) => new Date(d.at).getTime() >= oldest);
  const counts = { all: entries.length + decided.length, changes: 0, updates: 0, other: decided.length } as Record<Filter, number>;
  for (const e of entries) counts[kindOf(e)]++;
  const shown = [
    ...(filter === "all" ? entries : entries.filter((e) => kindOf(e) === filter)).map((e) => ({ at: new Date(e.at).getTime(), e, d: null })),
    ...(filter === "all" || filter === "other" ? decided : []).map((d) => ({ at: new Date(d.at).getTime(), e: null, d })),
  ].sort((a, b) => b.at - a.at);
  const { defs, people, teams } = data;
  // A type with more than one time-tracking field names which one the time went on.
  const timeFields = defs.fields.filter((f) => f.type === "time_tracking" && !f.archivedAt).length;
  const value = (f: FieldDef, v: unknown) => (
    <span className="sx-act-value" data-empty={v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) || undefined}>
      {v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) ? "Empty" : <FieldValue field={f} value={v} defs={defs} people={people} teams={teams} />}
    </span>
  );
  return (
    <div className="sx-act">
      <div className="sx-act-filter" role="group" aria-label="Show">
        {FILTERS.filter((f) => f.id === "all" || counts[f.id] > 0).map((f) => (
          <button key={f.id} type="button" className="sx-chip-btn" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}<span className="sx-chip-count">{counts[f.id]}</span>
          </button>
        ))}
      </div>
      <ol className="wl-feed sx-timeline">
        {shown.map(({ e, d }) => (d ? (
          <li key={d.id} className="sx-feed-item sx-tl-item" data-kind="other">
            <Face name={d.name} size="sm" />
            <div className="sx-feed-main">
              <div className="wl-feed-line sx-tl-line">
                <strong>{d.name}</strong>{d.client && <FromClient />} {d.decision === "approve" ? "approved" : "rejected"} {d.policy}
                <time className="sx-tl-time" dateTime={new Date(d.at).toISOString()} title={formatDateTime(d.at)}>{formatRelativeTime(d.at, { dateAfterDays: 7 })}</time>
              </div>
              {d.comment && <p className="wl-comment-body sx-activity-quote">{d.comment}</p>}
            </div>
          </li>
        ) : (
          <li key={e.eventId} className="sx-feed-item sx-tl-item" data-kind={kindOf(e)}>
            <Face name={e.principalName} agent={e.principalKind === "agent"} size="sm" />
            <div className="sx-feed-main">
              <div className="wl-feed-line sx-tl-line">
                <strong>{e.principalName}</strong>{e.principalKind === "agent" && <> <AgentTag compact /></>}{e.principalKind === "client" && <FromClient />}
                {" "}{e.update ? UPDATE_VERB[e.update.action] : e.comment?.parentId ? "replied" : VERB[e.kind]}
                {e.duplicatedFrom && <> (duplicated from {e.duplicatedFrom.deleted && "deleted record "}{e.duplicatedFrom.displayId})</>}
                {e.madeFrom && <> from <FromApp app={e.madeFrom.app} href={e.madeFrom.href}>{e.madeFrom.what}</FromApp></>}
                {e.time && <> <span className="sx-act-amount">{formatDuration(e.time.seconds)}</span>{timeFields > 1 && <> on {defs.fields.find((f) => f.key === e.time!.field)?.name ?? e.time.field}</>}</>}
                <time className="sx-tl-time" dateTime={new Date(e.at).toISOString()} title={formatDateTime(e.at)}>{formatRelativeTime(e.at, { dateAfterDays: 7 })}</time>
              </div>
              {e.comment && (updates.get(e.comment.id)?.deletedAt || e.comment.deletedAt
                ? <p className="wl-muted sx-deleted">This update was deleted.</p>
                : <div className="wl-comment-body sx-update-body sx-activity-quote" dangerouslySetInnerHTML={{ __html: updates.get(e.comment.id)?.html ?? "" }} />)}
              {e.kind !== "created" && e.changes.map((c, i) => {
                if ("attr" in c) {
                  if (c.attr === "client_hidden") return <div key={i} className="wl-feed-change sx-tl-change"><span className="sx-tl-field">{c.after ? "Hidden from the client" : "Shown to the client"}</span></div>;
                  return c.attr === "title"
                    ? <div key={i} className="wl-feed-change sx-tl-change"><span className="sx-tl-field">Title</span><span className="sx-act-value sx-act-text" data-empty={!c.before || undefined}>{c.before ? String(c.before) : "Empty"}</span><ArrowRight size={14} strokeWidth={2} aria-label="to" className="sx-tl-arrow" /><span className="sx-act-value sx-act-text" data-empty={!c.after || undefined}>{c.after ? String(c.after) : "Empty"}</span></div>
                    : null;
                }
                const f = defs.fields.find((x) => x.key === c.field);
                if (!f) return null;
                return isLinkField(f)
                  ? <div key={i} className="wl-feed-change sx-tl-change"><span className="sx-tl-field"><FieldIcon type={f.type} />{f.name}</span> changed
                      {e.deletedRecords?.filter((r) => [c.before, c.after].flat().includes(r.id)).map((r) =>
                        <span className="wl-muted" key={r.id}>Deleted record {r.displayId}</span>)}
                    </div>
                  : (
                    <div key={i} className="wl-feed-change sx-tl-change">
                      <span className="sx-tl-field"><FieldIcon type={f.type} />{f.name}</span>
                      {value(f, c.before)}<ArrowRight size={14} strokeWidth={2} aria-label="to" className="sx-tl-arrow" />{value(f, c.after)}
                    </div>
                  );
              })}
            </div>
          </li>
        )))}
      </ol>
      {next !== null && (
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-act-more" disabled={busy} onClick={() => void showOlder()}>
          {busy ? "Loading…" : "Show older activity"}
        </button>
      )}
    </div>
  );
}
