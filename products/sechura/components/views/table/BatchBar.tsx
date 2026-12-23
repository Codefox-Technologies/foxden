"use client";

import { Progress } from "@/packages/brand/react/Notice";
import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";
import { attempting } from "@/lib/ui/attempt";
import { useEffect, useRef, useState } from "react";
import { Archive, ArchiveRestore, ArrowRightLeft, Copy, Download, Eye, EyeOff, Globe, PenLine, Rows3, UserPlus, X } from "lucide-react";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import type { Condition } from "@/lib/core/query/ast";
import type { ViewDefinition } from "@/lib/core/views/types";
import type { Person, TeamRef } from "@/lib/ui/directory";
import type { BulkJobView, BulkResult, BulkSummary } from "@/lib/ui/bulk";
import type { UiState } from "@/lib/ui/run";
import { UNDO_REQUEST, UNDO_TOAST } from "@/lib/ui/undo-keys";
import { isInlineEditable } from "@/components/fields/format";
import { FieldEditor } from "@/components/fields/FieldEditor";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { ExportMenu } from "../BoardIO";
import type { RowSelection } from "./selection";
import { bulkAction, bulkJobAction, moveTargetsAction } from "@/app/(work)/table-actions";

/**
 * Every action is one call to the server's batch action (lib/ui/bulk.ts), which re-checks each record and
 * reports what it skipped. Undo undoes the whole batch as one step.
 */
export type BulkOpInput =
  | { kind: "set"; field: string; value: unknown }
  | { kind: "people"; field: string; mode: "add" | "remove" | "replace"; ids: Id[] }
  | { kind: "shift"; field: string; days: number }
  | { kind: "move_board"; board: string }
  | { kind: "archive" } | { kind: "restore" }
  | { kind: "client"; shown: boolean }
  | { kind: "duplicate"; withUpdates?: boolean };

interface BatchApi {
  run: (input: { board: string; params: Record<string, string>; selection: { ids: Id[] } | { all: true; group?: { key: unknown } }; op: BulkOpInput; confirmed?: boolean }) => Promise<UiState<BulkResult>>;
  job: (id: Id) => Promise<UiState<BulkJobView>>;
  boards: (board: string) => Promise<UiState<Array<{ key: string; name: string }>>>;
}
const api: BatchApi = { run: attempting(bulkAction as BatchApi["run"]), job: attempting(bulkJobAction as BatchApi["job"]), boards: attempting(moveTargetsAction as BatchApi["boards"]) };

const NO_BATCH = new Set(["file", "signature", "button", "time_tracking", "link", "dependency", "location"]);
const isPeople = (f: FieldDef) => f.type === "person" || f.type === "people";
const isDate = (f: FieldDef) => f.type === "date" || f.type === "datetime" || f.type === "date_range";
const n = (x: number) => x.toLocaleString("en-GB");
const records = (x: number) => `${n(x)} record${x === 1 ? "" : "s"}`;

export function BatchBar({ board, params, defs, people, teams, selection, loadedInScope, numbersOf, groupField, groupTargets, definition, viewName, onDone, onShowSkipped, archived = false, canExport = true, canArchive = true, client = null }: {
  board: string; params: Record<string, string>; defs: ObjectTypeDef; people: readonly Person[]; teams: readonly TeamRef[];
  selection: RowSelection;
  /** The loaded rows inside an "all" selection's scope ("only the N shown"). */
  loadedInScope: () => Id[];
  numbersOf: (ids: readonly Id[]) => number[];
  groupField: FieldDef | null;
  groupTargets: ReadonlyArray<{ key: unknown; label: string; colour?: string }> | null;
  definition: ViewDefinition; viewName: string;
  onDone: () => void;
  onShowSkipped: (numbers: number[]) => void;
  /** The view shows archived records (the archive filter): the bar restores instead of archiving. */
  archived?: boolean;
  /** The server refuses these anyway. */
  canExport?: boolean;
  canArchive?: boolean;
  /** The board's client, when this person decides what it sees. */
  client?: string | null;
}) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<BulkJobView | null>(null);
  const [skipped, setSkipped] = useState<BulkSummary | null>(null);
  const [field, setField] = useState<string>("");
  const [setOpen, setSetOpen] = useState(false);
  const [unread, setUnread] = useState(false);
  const [boards, setBoards] = useState<Array<{ key: string; name: string }> | null>(null);
  const count = selection.count;
  const value = selection.value;
  const shown = "all" in value ? loadedInScope().length : 0;
  const writable = defs.fields.filter((f) => !f.archivedAt && isInlineEditable(f) && !NO_BATCH.has(f.type) && !["formula", "rollup", "lookup", "ai", "auto_number"].includes(f.type));
  const peopleField = writable.find(isPeople) ?? null;

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // The bar goes with the selection: the keyboard goes back to the table, not to the top of the page.
  useEffect(() => () => {
    requestAnimationFrame(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>(".wl-grid")?.focus({ preventScroll: true }); });
  }, []);
  function follow(id: Id, missed = 0) {
    timer.current = setTimeout(async () => {
      const res = await api.job(id);
      // The batch runs on without us: an answer that didn't get through is asked for again, for a minute.
      if (!res.ok && !res.code && missed < 60) return follow(id, missed + 1);
      if (!res.ok || !res.data) { setJob(null); return void toast(res.error ?? "Couldn't follow the batch.", { tone: "danger" }); }
      setJob(res.data);
      if (res.data.status === "running") return follow(id);
      setJob(null);
      if (res.data.status === "failed") return void toast(res.data.failure ?? "The batch stopped.", { tone: "danger" });
      report(res.data.summary);
    }, 1000);
  }

  function report(s: BulkSummary) {
    setSkipped(s.skippedCount ? s : null);
    toast(`Changed ${records(s.changed)}${s.created.length ? `, made ${n(s.created.length)}` : ""}${s.skippedCount ? `; ${n(s.skippedCount)} skipped` : ""}.`, {
      tone: s.skippedCount ? "info" : "success", id: UNDO_TOAST, description: s.bookingClash,
      // Only when Undo reaches THIS batch: a board move writes no undo entry, so Undo would take an older one.
      action: s.changed && s.undoable ? { label: "Undo", onClick: () => window.dispatchEvent(new Event(UNDO_REQUEST)) } : undefined,
    });
    onDone();
  }

  async function run(op: BulkOpInput, confirmed = false) {
    setBusy(true);
    const sel = "all" in value ? { all: true as const, ...(value.sk !== null ? { group: { key: value.key } } : {}) } : { ids: value.ids };
    const res = await api.run({ board, params, selection: sel, op, confirmed });
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "That didn't work.", { tone: "danger" });
    const d = res.data;
    if (d.status === "confirm") {
      const ok = await confirm({ title: `Change ${records(d.count)}?`, message: "A batch this big runs in the background; a line here shows how far it has got. It can be undone as one step.", confirmLabel: "Go ahead" });
      if (ok) await run(op, true);
      return;
    }
    if (d.status === "queued") {
      setJob({ id: d.jobId, label: "", status: "running", total: d.count, processed: 0, failure: null, summary: { changed: 0, skipped: [], skippedCount: 0, created: [], undoable: false } });
      return follow(d.jobId);
    }
    report(d.summary);
  }

  async function archive() {
    if (!(await confirm({ title: `Archive ${records(count)}?`, message: "They leave every view. Restore them from the archive filter, or undo.", confirmLabel: "Archive", tone: "danger" }))) return;
    await run({ kind: "archive" });
  }

  // The export: the view as it is, narrowed to the selection (ticked rows by number; a group by its value).
  const exportDefinition = (): ViewDefinition => {
    let extra: Condition | null = null;
    if (!("all" in value)) extra = { op: "in", left: { attr: "number" }, right: numbersOf(value.ids) };
    else if (value.sk !== null && definition.groupBy) extra = value.key === null || value.key === undefined ? { op: "is_empty", left: definition.groupBy } : { op: "eq", left: definition.groupBy, right: value.key as string };
    return { ...definition, filter: extra ? (definition.filter ? { all: [definition.filter, extra] } : extra) : definition.filter };
  };

  const f = writable.find((x) => x.key === field) ?? null;
  return (
    <div className="sx-batch-dock">
    <div className="sx-batch-bar" role="region" aria-label="Batch actions">
      <span className="sx-batch-count sx-btn-shrink"><strong>{n(count)}</strong><span className="sx-btn-word"> selected</span></span>
      {"all" in value && shown > 0 && shown < count && (
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => selection.narrow(loadedInScope())}>Only the {n(shown)} shown</button>
      )}
      <span className="sx-batch-sep" aria-hidden="true" />
      <Popover open={setOpen} onOpenChange={(o) => { setSetOpen(o); if (!o) setField(""); }}>
        <PopoverTrigger className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="Set a field" disabled={busy || !!job}><PenLine {...ICON_SM} aria-hidden /><span className="sx-btn-word">Set a field</span></PopoverTrigger>
        <PopoverContent side="top" align="start" className="sx-batch-panel" aria-label="Set a field">
          <Select label="Column" value={field} placeholder="Choose a column" options={writable.map((x) => ({ id: x.key, label: x.name }))} onChange={setField} />
          {f && <SetValue key={f.key} field={f} defs={defs} people={people} teams={teams} onApply={(op) => { setSetOpen(false); setField(""); void run(op); }} />}
        </PopoverContent>
      </Popover>
      {peopleField && (
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="Assign" disabled={busy || !!job} onClick={() => { setField(peopleField.key); setSetOpen(true); }}>
          <UserPlus {...ICON_SM} aria-hidden /><span className="sx-btn-word">Assign</span>
        </button>
      )}
      {groupField && groupTargets && groupTargets.length > 0 && (
        <Menu>
          <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="Move to group" disabled={busy || !!job}><Rows3 {...ICON_SM} aria-hidden /><span className="sx-btn-word">Move to group</span></MenuTrigger>
          <MenuContent side="top" aria-label="Move to group">
            {groupTargets.map((t) => (
              <MenuItem key={JSON.stringify(t.key)} onSelect={() => void run(t.key === null || t.key === undefined ? { kind: "set", field: groupField.key, value: null } : { kind: "set", field: groupField.key, value: t.key })}>
                <span className="wl-dot" data-colour={t.colour ?? "grey"} aria-hidden="true" />{t.label}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      )}
      <Menu>
        <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="Move to board" disabled={busy || !!job}
          onClick={() => { if (!boards) setUnread(false); void api.boards(board).then((r) => { setBoards(r.ok && r.data ? r.data : null); setUnread(!r.ok); }); }}>
          <ArrowRightLeft {...ICON_SM} aria-hidden /><span className="sx-btn-word">Move to board</span>
        </MenuTrigger>
        <MenuContent side="top" aria-label="Move to board">
          {unread ? <div className="sx-menu-label" role="alert">Couldn't load your boards. Open this again to retry.</div>
            : boards === null ? <div className="sx-menu-label"><Loading label="Loading your boards"><Skeleton width={140} height={14} /></Loading></div>
            : boards.length === 0 ? <div className="sx-menu-label">No other board of this kind you can add to</div>
            : boards.map((b) => <MenuItem key={b.key} onSelect={() => void run({ kind: "move_board", board: b.key })}>{b.name}</MenuItem>)}
        </MenuContent>
      </Menu>
      <Menu>
        <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="Duplicate" disabled={busy || !!job}><Copy {...ICON_SM} aria-hidden /><span className="sx-btn-word">Duplicate</span></MenuTrigger>
        <MenuContent side="top" aria-label="Duplicate">
          <MenuItem onSelect={() => void run({ kind: "duplicate" })}>Duplicate</MenuItem>
          <MenuItem onSelect={() => void run({ kind: "duplicate", withUpdates: true })}>Duplicate with updates</MenuItem>
        </MenuContent>
      </Menu>
      {client && !archived && (
        <Menu>
          <MenuTrigger className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="What the client sees" disabled={busy || !!job}><Globe {...ICON_SM} aria-hidden /><span className="sx-btn-word">Client</span></MenuTrigger>
          <MenuContent side="top" aria-label="What the client sees">
            <MenuItem onSelect={() => void run({ kind: "client", shown: true })}><Eye {...ICON_SM} aria-hidden />Show to {client}</MenuItem>
            <MenuItem onSelect={() => void run({ kind: "client", shown: false })}><EyeOff {...ICON_SM} aria-hidden />Hide from {client}</MenuItem>
          </MenuContent>
        </Menu>
      )}
      {!canArchive ? null : archived
        ? <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="Restore" disabled={busy || !!job} onClick={() => void run({ kind: "restore" })}><ArchiveRestore {...ICON_SM} aria-hidden /><span className="sx-btn-word">Restore</span></button>
        : <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-btn-shrink" title="Archive" disabled={busy || !!job} onClick={() => void archive()}><Archive {...ICON_SM} aria-hidden /><span className="sx-btn-word">Archive</span></button>}
      {canExport && <span className="sx-batch-export"><ExportMenu boardKey={board} viewName={viewName} searching={false} definition={exportDefinition()} label="Export the selection" icon={<Download {...ICON_SM} aria-hidden />} /></span>}
      <span className="wl-spacer" />
      {job && (
        <span className="sx-batch-progress" role="status">
          <Progress size="sm" max={job.total} value={job.processed} label={`${n(job.processed)} of ${n(job.total)}`} aria-label="Batch progress" />
        </span>
      )}
      {skipped && !job && (
        <span className="sx-batch-skipped" role="status">
          {n(skipped.skippedCount)} skipped
          {skipped.skipped.some((x) => x.number !== null) && (
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => onShowSkipped(skipped.skipped.flatMap((x) => (x.number === null ? [] : [x.number])))}>Show them</button>
          )}
        </span>
      )}
      <button type="button" className="sx-icon-btn" aria-label="Clear the selection" title="Clear the selection (Esc)" onClick={() => { setSkipped(null); selection.clear(); }}><X {...ICON_SM} aria-hidden /></button>
    </div>
    </div>
  );
}

function SetValue({ field, defs, people, teams, onApply }: { field: FieldDef; defs: ObjectTypeDef; people: readonly Person[]; teams: readonly TeamRef[]; onApply: (op: BulkOpInput) => void }) {
  const [mode, setMode] = useState<"set" | "add" | "remove" | "replace" | "shift">(field.type === "people" ? "add" : "set");
  const [days, setDays] = useState("7");
  const modes: Array<[typeof mode, string]> = field.type === "people" ? [["add", "Add"], ["remove", "Remove"], ["replace", "Replace"]]
    : isDate(field) ? [["set", "Set to"], ["shift", "Shift by days"]] : [];
  return (
    <div className="sx-batch-value">
      {modes.length > 0 && (
        <div className="sx-batch-modes" role="radiogroup" aria-label="How">
          {modes.map(([m, label]) => <button key={m} type="button" role="radio" aria-checked={mode === m} className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => setMode(m)}>{label}</button>)}
        </div>
      )}
      {mode === "shift" ? (
        <form className="sx-batch-shift" onSubmit={(e) => { e.preventDefault(); const d = Number(days); if (Number.isInteger(d) && d !== 0) onApply({ kind: "shift", field: field.key, days: d }); }}>
          <input className="fx-input fx-input-sm" type="number" aria-label="Days (negative moves earlier)" value={days} onChange={(e) => setDays(e.target.value)} />
          <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm">Shift</button>
        </form>
      ) : (
        <FieldEditor key={mode} field={field} value={null} defs={defs} people={people} teams={teams} autoFocus={false}
          onCancel={() => undefined}
          onCommit={(v) => {
            if (isPeople(field) && field.type === "people") onApply({ kind: "people", field: field.key, mode: mode as "add" | "remove" | "replace", ids: (v as Id[] | null) ?? [] });
            else onApply({ kind: "set", field: field.key, value: v ?? null });
          }} />
      )}
    </div>
  );
}
