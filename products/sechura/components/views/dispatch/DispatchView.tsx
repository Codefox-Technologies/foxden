"use client";

import { NoMatch, type ViewFilter } from "@/components/views/ViewStates";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { slotAtPointer } from "@/packages/brand/react/grid-state";
import { draggable, dropTargetForElements, monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { liftPreview, scrollWhileDragging, scrollWindowWhileDragging, useSettle } from "@/components/dnd/drag";
import { ArrowRightLeft, ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import type { Id, RecordRow } from "@/lib/core/types";
import { round1, type Conflict } from "@/lib/core/capacity/math";
import { addDays } from "@/lib/core/capacity/time";
import { packLanes, slotSpan } from "@/lib/ui/dispatch-layout";
import type { DispatchData, DispatchJob, DispatchRowRef, RecordRef } from "@/lib/ui/resource-views";
import type { UiState } from "@/lib/ui/run";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { toast } from "@/packages/brand/react/Toaster";
import { ICON } from "@/components/ui/icons";
import { Select } from "@/components/ui/Select";
import "../resource-views.css";
import { HScrollBar } from "../HScrollBar";
import { shortDate } from "@codefox/shared/format/index.ts";

/**
 * Every job also has a "Move to…" dialog, the keyboard and screen-reader path. Conflicts (double-booked, away,
 * over capacity) are computed on the server from readable records only.
 */
export interface MoveRequest { recordId: Id; expectedVersion: number; fromRow: string | null; toRow: string; day: string; hour?: number }

type Props = {
  data: DispatchData;
  canEdit: boolean;
  move: (m: MoveRequest) => Promise<UiState<RecordRow>>;
  onWindow: (extra: Record<string, string>) => void;
  onOpen: (id: Id) => void;
  onChanged: () => void;
  filter?: ViewFilter;
};

interface Slot { day: string; hour?: number; label: string }
const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts }).format(new Date(`${d}T00:00:00Z`));
const yearIfOther = (d: string) => (d.startsWith(`${new Date().getFullYear()}-`) ? undefined : "numeric" as const);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

function slotsOf(d: DispatchData): Slot[] {
  return d.mode === "hours"
    ? d.hours.map((h) => ({ day: d.anchor, hour: h, label: hh(h) }))
    : d.days.map((day) => ({ day, label: fmtDay(day, { weekday: "short", day: "numeric" }) }));
}

function conflictText(c: Conflict, names: Map<Id, string>): string {
  if (c.kind === "double_booked") return `Double-booked with ${c.with.map((id) => names.get(id) ?? "another job").join(", ")}`;
  if (c.kind === "absent") return "Away that day";
  return "Over capacity that day";
}

function Job({ job, rowId, canEdit, names, style, onOpen, onMove, col, span = 1, landed = false }: {
  job: DispatchJob | RecordRef; rowId: string | null; canEdit: boolean; names: Map<Id, string>;
  style?: CSSProperties; onOpen: (id: Id) => void; onMove: () => void;
  span?: number; landed?: boolean;
  /** Its column on the board, for a screen reader (none while it isn't scheduled). */
  col?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!ref.current || !canEdit) return;
    return draggable({
      element: ref.current,
      getInitialData: () => ({ kind: "wl-job", recordId: job.id, version: job.version, fromRow: rowId, span, title: `${job.displayId} ${job.title}`, colour: ("colour" in job && job.colour) || "" }),
      onGenerateDragPreview: ({ nativeSetDragImage, location }) => liftPreview({ nativeSetDragImage, source: ref.current!, input: location.current.input, tilt: 2 }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [canEdit, job.id, job.version, rowId, span]); // eslint-disable-line react-hooks/exhaustive-deps
  const conflicts = "conflicts" in job ? job.conflicts : [];
  const why = conflicts.map((c) => conflictText(c, names)).join(". ");
  return (
    <div ref={ref} role={rowId ? "gridcell" : undefined} aria-colindex={col} className="wl-dp-job" style={style} data-dragging={dragging} data-conflict={conflicts.length > 0} data-record={job.id} data-landed={landed || undefined}
      data-colour={("colour" in job && job.colour) || undefined} title={`${job.displayId} ${job.title}${why ? `. ${why}` : ""}`}>
      {conflicts.length > 0 && <span className="wl-dp-flag" aria-hidden><TriangleAlert size={14} /></span>}
      <button type="button" className="wl-dp-job-title" onClick={() => onOpen(job.id)}>
        {job.displayId} {job.title}{why && <span className="wl-sr">. {why}</span>}
      </button>
      {canEdit && <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-xs" aria-label={`Move ${job.displayId} to…`} title="Move to…" onClick={onMove}><ArrowRightLeft aria-hidden /></button>}
    </div>
  );
}

function Row({ row, data, slots, jobs, canEdit, names, onOpen, onMove, pending, landed }: {
  row: DispatchRowRef; data: DispatchData; slots: Slot[]; jobs: DispatchJob[]; canEdit: boolean; names: Map<Id, string>;
  onOpen: (id: Id) => void; onMove: (job: DispatchJob, fromRow: string) => void;
  pending?: Pending | null; landed?: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<number | null>(null);
  const [carried, setCarried] = useState<{ title: string; colour: string; span: number } | null>(null);
  useEffect(() => {
    if (!ref.current || !canEdit) return;
    const el = ref.current;
    return dropTargetForElements({
      element: el,
      getData: () => ({ kind: "wl-row", rowId: row.id }),
      canDrop: ({ source }) => source.data.kind === "wl-job",
      onDragEnter: ({ source }) => setCarried({ title: String(source.data.title ?? ""), colour: String(source.data.colour ?? ""), span: Number(source.data.span) || 1 }),
      onDrag: ({ location }) => setOver(slotAt(el, location.current.input.clientX)),
      onDragLeave: () => { setOver(null); setCarried(null); },
      onDrop: () => { setOver(null); setCarried(null); },
    });
  }, [canEdit, row.id]);

  const w = { mode: data.mode, from: data.from, to: data.to, hours: data.hours };
  // A job dropped on another row (or slot) leaves its old place at once and shows in its new one.
  const placed = jobs.filter((j) => !(pending && pending.id === j.id && pending.fromRow === row.id))
    .flatMap((j) => { const s = slotSpan(j, w); return s ? [{ j, ...s }] : []; });
  if (pending && pending.toRow === row.id) placed.push({ j: pending.job as DispatchJob, col: pending.slot, span: Math.max(1, Math.min(pending.span, slots.length - pending.slot)) });
  const lanes = packLanes(placed);
  const laneCount = Math.max(1, ...lanes.map((l) => l + 1));
  const load = row.kind === "person" ? data.loads[row.id] ?? {} : {};
  const away = (day: string) => row.kind === "person" && data.absences.some((a) => a.principalId === row.id && a.start <= day && day <= a.end);
  const dayLoad = load[data.anchor];

  return (
    <div ref={ref} role="row" className="wl-rv-grid" style={{ gridTemplateColumns: columnsOf(data, slots), gridTemplateRows: `repeat(${laneCount}, minmax(30px, auto))` }}>
      <div role="rowheader" className="wl-rv-label" style={{ gridRow: `1 / span ${laneCount}` }}>
        <span>{row.name}</span>
        {row.kind === "person" && data.mode === "hours" && dayLoad && (
          <small className="wl-dp-load" data-over={dayLoad.assigned > dayLoad.available + 1e-9}>{round1(dayLoad.assigned)}h / {round1(dayLoad.available)}h</small>
        )}
      </div>
      {slots.map((s, i) => {
        const l = load[s.day];
        return (
          <div key={i} role="gridcell" data-slot={i} className="wl-dp-cell" style={{ gridColumn: i + 2, gridRow: `1 / span ${laneCount}` }}
            data-drop={over === i} data-absent={away(s.day)} data-over={data.mode === "days" && !!l && l.assigned > l.available + 1e-9}
            aria-label={`${row.name}, ${s.hour !== undefined ? s.label : fmtDay(s.day, { weekday: "long", day: "numeric", month: "long" })}${away(s.day) ? ", away" : ""}`} />
        );
      })}
      {placed.map(({ j, col, span }, i) => (
        <Job key={j.id} job={j} rowId={row.id} canEdit={canEdit} names={names} onOpen={onOpen} onMove={() => onMove(j, row.id)} col={col + 2} span={span}
          landed={landed === j.id && (!pending || pending.id !== j.id || pending.toRow === row.id)}
          style={{ gridColumn: `${col + 2} / span ${span}`, gridRow: lanes[i]! + 1, position: "relative", zIndex: 1, alignSelf: "center" }} />
      ))}
      {over !== null && carried && (
        <div className="wl-dp-landing" aria-hidden="true" data-colour={carried.colour || undefined}
          style={{ gridColumn: `${over + 2} / span ${Math.max(1, Math.min(carried.span, slots.length - over))}`, gridRow: `1 / span ${laneCount}` }}>
          <span>{carried.title}</span>
        </div>
      )}
    </div>
  );
}

/** Drawn where it went until the board re-reads it. */
interface Pending { id: Id; job: DispatchJob | RecordRef; fromRow: string | null; toRow: string; slot: number; span: number }

/** Fixed tracks, so every row's columns line up with the header whatever the jobs hold. */
// --wl-rv-label-w is 200, narrower on a phone (resource-views.css).
const columnsOf = (d: DispatchData, slots: Slot[]) => `var(--wl-rv-label-w, 200px) repeat(${slots.length}, ${d.mode === "hours" ? "88px" : "150px"})`;

function slotAt(row: HTMLElement, x: number): number | null {
  const cell = slotAtPointer(row.querySelectorAll<HTMLElement>("[data-slot]"), x, (slot) => slot.getBoundingClientRect());
  return cell ? Number(cell.dataset.slot) : null;
}

export function DispatchView({ data, canEdit, move, onWindow, onOpen, onChanged, filter }: Props) {
  const slots = slotsOf(data);
  const none = !data.jobs.length && !data.unscheduled.length;
  // The hour it is where the board keeps its time: on today's hours, only that one is marked.
  const nowHour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: data.timezone }).format(new Date()));
  const names = new Map<Id, string>([...data.jobs, ...data.unscheduled].map((j) => [j.id, j.displayId]));
  const [moving, setMoving] = useState<{ job: DispatchJob | RecordRef; fromRow: string | null } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [landed, settle] = useSettle(700);
  // The board's next read has the job in its new place: the drawn copy gives way to it.
  // It is drawn again there, so the keyboard goes back to it, not to the top of the page.
  const tried = useRef<Id | null>(null);
  useEffect(() => {
    setPending(null);
    if (tried.current && document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-record="${tried.current}"] .wl-dp-job-title`)?.focus({ preventScroll: true });
    tried.current = null;
  }, [data]);
  const step = data.mode === "hours" ? 1 : 7;
  const spanParam: Record<string, string> = data.timed ? { span: data.mode === "hours" ? "day" : "week" } : {};

  async function run(m: MoveRequest) {
    const res = await move(m);
    tried.current = m.recordId;
    if (!res.ok) {
      if (res.code !== "version_conflict") { toast(res.error ?? "Not moved. Try again.", { tone: "danger" }); return false; }
      toast(`Somebody else changed ${names.get(m.recordId) ?? "it"} first, so your move wasn't made. The board shows where it is now.`, { tone: "info" });
      // The move was picked from where it stood before.
      setMoving(null);
      onChanged();
      return false;
    }
    onChanged();
    return true;
  }

  const runRef = useRef(run);
  const slotsRef = useRef(slots);
  const jobsRef = useRef([...data.jobs, ...data.unscheduled]);
  useEffect(() => { runRef.current = run; slotsRef.current = slots; jobsRef.current = [...data.jobs, ...data.unscheduled]; });
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    return combine(
      ...(el && canEdit ? [scrollWhileDragging(el, ["wl-job"])] : []),
      ...(canEdit ? [scrollWindowWhileDragging(["wl-job"])] : []),
      monitorForElements({
        canMonitor: ({ source }) => source.data.kind === "wl-job",
        onDrop: ({ source, location }) => {
          const target = location.current.dropTargets[0];
          if (!target || target.data.kind !== "wl-row") return;
          const i = slotAt(target.element as HTMLElement, location.current.input.clientX);
          const slot = i === null ? undefined : slotsRef.current[i];
          if (!slot || i === null) return;
          const id = source.data.recordId as Id;
          const fromRow = (source.data.fromRow as string | null) ?? null, toRow = target.data.rowId as string;
          const job = jobsRef.current.find((j) => j.id === id);
          // Drawn where it was dropped at once; slid back (with the reason) when the move is refused.
          if (job) setPending({ id, job, fromRow, toRow, slot: i, span: Number(source.data.span) || 1 });
          settle(id);
          void runRef.current({ recordId: id, expectedVersion: source.data.version as number, fromRow, toRow, day: slot.day, hour: slot.hour })
            .then((ok) => { if (!ok) { setPending(null); settle(id); } });
        },
      }),
    );
  }, [canEdit, settle]);

  const today = data.today;
  return (
    <div>
      <div className="wl-rv-toolbar">
        <div className="sx-cal-nav">
          <button type="button" className="sx-icon-btn" aria-label="Earlier" onClick={() => onWindow({ ...spanParam, date: addDays(data.anchor, -step) })}><ChevronLeft {...ICON} aria-hidden /></button>
          <button type="button" className="sx-icon-btn" aria-label="Later" onClick={() => onWindow({ ...spanParam, date: addDays(data.anchor, step) })}><ChevronRight {...ICON} aria-hidden /></button>
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => onWindow({ ...spanParam, date: today })}>Today</button>
        </div>
        <span className="wl-rv-range">
          {data.mode === "hours" ? fmtDay(data.anchor, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
            : `${shortDate(`${data.from}T00:00:00Z`, { timeZone: "UTC" })} – ${fmtDay(data.to, { day: "numeric", month: "short", year: "numeric" })}`}
        </span>
        {data.timed && <span className="wl-spacer" />}
        {data.timed && (
          <Segmented size="sm" label="Span" value={data.mode === "hours" ? "day" : "week"} options={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]}
            onValueChange={(v) => onWindow({ span: v, date: data.anchor })} />
        )}
      </div>
      {(data.truncated || data.rowsTruncated) && (
        <p className="wl-rv-note" role="status">
          {data.rowsTruncated ? "Only the first 50 resources are shown. " : ""}{data.truncated ? "Only the first 2,000 jobs are placed. " : ""}Narrow the filter to see the rest.
        </p>
      )}
      {none && filter && <NoMatch strip filter={filter} what=" in these dates" />}

      <div ref={scroller} className="wl-rv-scroll" role="grid" aria-label="Dispatch board">
        <div role="row" className="wl-rv-grid" style={{ gridTemplateColumns: columnsOf(data, slots), position: "sticky", top: 0, zIndex: 3 }}>
          <div role="columnheader" className="wl-rv-head wl-rv-corner">{data.rows.some((r) => r.kind === "resource") ? "Resource" : "Person"}</div>
          {slots.map((s, i) => <div role="columnheader" key={i} className="wl-rv-head" data-today={s.day === today && (s.hour === undefined || s.hour === nowHour)}>{s.label}</div>)}
        </div>
        {data.rows.map((row) => (
          <Row key={row.id || "~unassigned"} row={row} data={data} slots={slots} canEdit={canEdit} names={names} onOpen={onOpen} pending={pending} landed={landed}
            jobs={data.jobs.filter((j) => j.rowIds.includes(row.id))} onMove={(job, fromRow) => setMoving({ job, fromRow })} />
        ))}
      </div>
      <HScrollBar target={scroller} />

      <section className="wl-dp-tray" aria-label="Not scheduled">
        <h3 className="wl-section-title">Not scheduled ({data.unscheduled.length}{data.unscheduled.length === 50 ? "+" : ""})</h3>
        {data.unscheduled.length === 0 ? <p className="wl-muted">{none ? filter ? "Nothing waiting for a time matches." : "Nothing to schedule yet." : "Everything here has a time."}</p> : (
          <ul>{data.unscheduled.filter((j) => pending?.id !== j.id).map((j) => <li key={j.id}><Job job={j} rowId={null} canEdit={canEdit} names={names} onOpen={onOpen} onMove={() => setMoving({ job: j, fromRow: null })} /></li>)}</ul>
        )}
      </section>

      {moving && (
        <MoveDialog data={data} slots={slots} job={moving.job} fromRow={moving.fromRow} onClose={() => setMoving(null)}
          onMove={async (toRow, slot) => {
            const ok = await run({ recordId: moving.job.id, expectedVersion: moving.job.version, fromRow: moving.fromRow, toRow, day: slot.day, hour: slot.hour });
            if (ok) setMoving(null);
          }} />
      )}
    </div>
  );
}

function MoveDialog({ data, slots, job, fromRow, onClose, onMove }: {
  data: DispatchData; slots: Slot[]; job: DispatchJob | RecordRef; fromRow: string | null;
  onClose: () => void; onMove: (toRow: string, slot: Slot) => Promise<void>;
}) {
  const placed = "startDay" in job ? job : null;
  const initialSlot = Math.max(0, slots.findIndex((s) => placed && s.day === placed.startDay && (s.hour === undefined || s.hour === Math.floor(placed.startHour ?? -1))));
  const [row, setRow] = useState(fromRow ?? "");
  const [slot, setSlot] = useState(initialSlot);
  const [busy, setBusy] = useState(false);
  const who = data.rows.some((r) => r.kind === "resource") ? "Resource" : "Person";
  const when = data.mode === "hours" ? "Time" : "Day";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Move {job.displayId}</DialogTitle>
        <DialogDescription>{job.title}</DialogDescription>
        <form className="wl-dp-move" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onMove(row, slots[slot]!); } finally { setBusy(false); } }}>
          <div className="fx-label">{who}
            <Select label={who} value={row} onChange={setRow} options={data.rows.map((r) => ({ id: r.id, label: fromRow === null && r.id === "" ? "As it is now" : r.name }))} />
          </div>
          <div className="fx-label">{when}
            <Select label={when} value={String(slot)} onChange={(v) => setSlot(Number(v))}
              options={slots.map((s, i) => ({ id: String(i), label: s.hour !== undefined ? `${fmtDay(s.day, { weekday: "short", day: "numeric", month: "short", year: yearIfOther(s.day) })} ${s.label}` : fmtDay(s.day, { weekday: "long", day: "numeric", month: "short", year: yearIfOther(s.day) }) }))} />
          </div>
          <DialogFooter>
            <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy}>{busy ? "Moving…" : "Move"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
