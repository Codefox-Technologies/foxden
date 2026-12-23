"use client";

import { Loading, SkeletonText } from "@/packages/brand/react/Skeleton";
import { EmptyState } from "@/packages/brand/react/feedback";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState } from "react";
import { ArrowRight, Undo2 } from "lucide-react";
import { formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import { boardActivityAction } from "@/app/(work)/activity-actions";
import { FieldValue } from "@/components/fields/FieldValue";
import { Face } from "@/components/people/Who";
import { UPDATE_VERB, VERB } from "@/components/record/Activity";
import { Select } from "@/components/ui/Select";
import type { BoardActivityPage } from "@/lib/core/activity/board";
import type { HistoryChange } from "@/lib/core/card/history";
import type { BoardPageData } from "@/lib/ui/board-data";
import { isLinkField } from "@/lib/ui/field-kinds";
import { UNDO_REQUEST } from "@/lib/ui/undo-keys";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import "./activity.css";

type Data = Pick<BoardPageData, "board" | "defs" | "people" | "teams">;
const all = { person: "", field: "", kind: "", from: "", to: "" };
const kinds = [
  { id: "", label: "All changes" }, { id: "create", label: "Created" }, { id: "edit", label: "Edited" },
  { id: "archive", label: "Archived, restored or deleted" }, { id: "comment", label: "Comments" }, { id: "automation", label: "Automations" },
];

function Change({ change: c, data, page }: { change: HistoryChange; data: Data; page: BoardActivityPage }) {
  const { defs, people, teams } = data;
  const field = "field" in c ? defs.fields.find((f) => f.key === c.field) : undefined;
  const attr = "attr" in c ? c.attr : null;
  const label = field?.name ?? (attr === "board_id" ? "Board" : attr === "title" ? "Title" : attr === "parent_id" ? "Parent" : attr === "client_hidden" ? "Client" : "");
  if (!label) return null;
  const value = (v: unknown) => {
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) return "Empty";
    if (attr === "client_hidden") return v ? "Hidden from them" : "Shown to them";
    if (attr === "board_id") return page.boards[String(v)] ?? "Unavailable";
    if (attr === "parent_id" || (field && isLinkField(field))) return [v].flat().map((id) => {
      const row = page.records[String(id)];
      return row?.deleted ? `Deleted record ${row.displayId}` : row?.title ?? "Unavailable";
    }).join(", ");
    if (field) return <FieldValue field={field} value={v} defs={defs} people={people} teams={teams} />;
    return String(v);
  };
  return <div className="wl-feed-change sx-tl-change"><span className="sx-tl-field">{label}</span>
    <span className="sx-act-value">{value(c.before)}</span>
    <ArrowRight size={14} strokeWidth={2} aria-label="to" className="sx-tl-arrow" />
    <span className="sx-act-value">{value(c.after)}</span>
  </div>;
}

export function BoardActivity({ data, onOpen, onClose }: { data: Data; onOpen: (id: string) => void; onClose: () => void }) {
  const [filters, setFilters] = useState(all);
  const [pages, setPages] = useState<BoardActivityPage[]>([]);
  const [before, setBefore] = useState<number>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [tries, setTries] = useState(0);
  const filtered = Object.values(filters).some(Boolean);
  const clear = () => { setPages([]); setFilters(all); setBefore(undefined); };
  const filter = (k: keyof typeof all, v: string) => {
    setFilters((prev) => ({ ...prev, [k]: v }));
    setPages([]);
    setBefore(undefined);
  };
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    void attempt(boardActivityAction({
      board: data.board.key, before, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
    })).then((res) => {
      if (!active) return;
      if (res.data) setPages((p) => before ? [...p, res.data!] : [res.data!]);
      else setError(res.error || "Couldn't load activity.");
      setBusy(false);
    });
    return () => { active = false; };
  }, [data.board.key, filters, before, tries]);
  const next = pages.at(-1)?.nextBefore;
  const undo = (entryId: number) => {
    onClose();
    window.dispatchEvent(new CustomEvent(UNDO_REQUEST, { detail: { entryId } }));
  };
  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="lg" aria-label="Board activity">
        <DrawerHeader title="Board activity" subtitle="You can undo your recent changes for seven days." />
        <div className="sx-board-history">
          <div className="sx-history-filters">
            <Select label="Person" value={filters.person} onChange={(v) => filter("person", v)}
              options={[{ id: "", label: "Everyone" }, ...data.people.map(({ id, name }) => ({ id, label: name }))]} />
            <Select label="Field" value={filters.field} onChange={(v) => filter("field", v)}
              options={[{ id: "", label: "All fields" }, ...data.defs.fields.map(({ key, name }) => ({ id: key, label: name }))]} />
            <Select label="Change kind" value={filters.kind} onChange={(v) => filter("kind", v)} options={kinds} />
            <label className="fx-label">From<input type="date" className="fx-input" value={filters.from} max={filters.to} onChange={(e) => filter("from", e.target.value)} /></label>
            <label className="fx-label">To<input type="date" className="fx-input" value={filters.to} min={filters.from} onChange={(e) => filter("to", e.target.value)} /></label>
            {filtered && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={clear}>Clear filters</button>}
          </div>
          <ol className="wl-feed sx-timeline" aria-busy={busy}>
            {pages.flatMap((page) => page.items.map((e) => {
              const rec = page.records[e.recordId];
              return <li key={e.eventId} className="sx-feed-item sx-tl-item">
                <Face name={e.principalName} agent={e.principalKind === "agent"} size="sm" />
                <div className="sx-feed-main">
                  <div className="wl-feed-line sx-tl-line">
                    <strong>{e.principalName}</strong>{" "}
                    {e.type === "deleted" ? `deleted record ${e.displayId}` : e.update ? UPDATE_VERB[e.update.action] : VERB[e.kind]}
                    {e.type === "event" && e.cause === "automation" && " via automation"}
                    <time className="sx-tl-time" dateTime={new Date(e.at).toISOString()} title={formatDateTime(e.at)}>{formatRelativeTime(e.at, { dateAfterDays: 7 })}</time>
                  </div>
                  {e.type === "event" && <>
                    <button className="fx-btn fx-btn-ghost fx-btn-sm sx-history-link" type="button" onClick={() => { onClose(); onOpen(e.recordId); }}>
                      {rec?.displayId} · {rec?.title}
                    </button>
                    {e.comment && <p className="sx-activity-quote">{e.comment.deletedAt ? "This comment was deleted." : e.comment.body}</p>}
                    {e.changes.map((c, i) => <Change key={i} change={c} page={page} data={data} />)}
                  </>}
                </div>
                {e.type === "event" && e.undoEntry && <button className="fx-btn fx-btn-sm" type="button" onClick={() => undo(e.undoEntry!)}>
                  <Undo2 size={16} aria-hidden />{e.undoBatch ? "Undo batch" : "Undo"}
                </button>}
              </li>;
            }))}
          </ol>
          {error ? <LoadFailed onRetry={() => setTries((n) => n + 1)}>{error}</LoadFailed>
            : busy ? <Loading label="Loading activity"><SkeletonText lines={4} /></Loading>
            : !pages.some((p) => p.items.length) && (next ? <p role="status">No matching changes on this page.</p>
              : <EmptyState bare headingLevel={3} filtered={filtered} title={filtered ? "No matching changes" : "No changes yet"}
                  hint={filtered ? undefined : "What people and automations change on this board shows here."}
                  action={filtered ? <button type="button" className="fx-btn fx-btn-sm" onClick={clear}>Clear filters</button> : undefined} />)}
          {next && <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => setBefore(next)}>Show older activity</button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
