"use client";

import { NoMatch, type ViewFilter } from "@/components/views/ViewStates";
import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, SlidersHorizontal } from "lucide-react";
import type { Id } from "@/lib/core/types";
import { round1, type WeekHours } from "@/lib/core/capacity/math";
import { addDays, daysBetween } from "@/lib/core/capacity/time";
import type { WorkloadData } from "@/lib/ui/resource-views";
import type { UiState } from "@/lib/ui/run";
import { Person } from "@/packages/brand/react/Avatar";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { Select } from "@/components/ui/Select";
import { ICON } from "@/components/ui/icons";
import "../resource-views.css";
import { HScrollBar } from "../HScrollBar";
import { shortDate } from "@codefox/shared/format/index.ts";

/**
 * Every number comes from records the viewer can read. Admins set capacity and anyone's absences; everyone
 * records their own.
 */
export interface WorkloadApi {
  saveCapacity: (input: { principalId: Id; hours: number[] }) => Promise<UiState<unknown>>;
  addAbsence: (input: { principalId: Id; start: string; end: string }) => Promise<UiState<unknown>>;
  deleteAbsence: (absenceId: Id) => Promise<UiState<void>>;
}

type Props = {
  data: WorkloadData;
  api: WorkloadApi;
  onWindow: (extra: Record<string, string>) => void;
  onOpen: (id: Id) => void;
  onChanged: () => void;
  filter?: ViewFilter;
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DEFAULT: WeekHours = [8, 8, 8, 8, 8, 0, 0];
const fmtDay = (d: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts }).format(new Date(`${d}T00:00:00Z`));
const shortDay = (d: string) => shortDate(`${d}T00:00:00Z`, { timeZone: "UTC" });
const h = (n: number) => `${round1(n).toLocaleString("en-GB")}h`;

export function WorkloadView({ data, api, onWindow, onOpen, onChanged, filter }: Props) {
  const names = new Map(data.people.map((p) => [p.id, p.name]));
  const step = data.period === "day" ? 14 : 7 * 8;
  const [editing, setEditing] = useState<Id | null>(null);
  const [absenceFor, setAbsenceFor] = useState<Id | null>(null);
  const cols = data.rows[0]?.cells ?? [];
  const today = data.today;
  const scroller = useRef<HTMLDivElement>(null);

  return (
    <div>
      <div className="wl-rv-toolbar">
        <div className="sx-cal-nav">
          <button type="button" className="sx-icon-btn" aria-label="Earlier" onClick={() => onWindow({ period: data.period, from: addDays(data.from, -step) })}><ChevronLeft {...ICON} aria-hidden /></button>
          <button type="button" className="sx-icon-btn" aria-label="Later" onClick={() => onWindow({ period: data.period, from: addDays(data.from, step) })}><ChevronRight {...ICON} aria-hidden /></button>
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => onWindow({ period: data.period, from: today })}>Today</button>
        </div>
        <span className="wl-rv-range">{shortDay(data.from)} – {fmtDay(data.to, { day: "numeric", month: "short", year: "numeric" })}</span>
        <span className="wl-spacer" />
        <Segmented size="sm" label="Period" value={data.period} options={[{ value: "day", label: "Days" }, { value: "week", label: "Weeks" }]}
          onValueChange={(v) => onWindow({ period: v, from: data.from })} />
        <button type="button" className="fx-btn fx-btn-sm" onClick={() => setAbsenceFor(data.me)}>Absences…</button>
      </div>
      {data.truncated && <p className="wl-rv-note" role="status">Only the first 2,000 matching records are counted. Narrow the filter to see the rest.</p>}
      {!Object.keys(data.records).length && (filter ? <NoMatch strip filter={filter} what=" in these dates" /> : <p className="wl-rv-note" role="status">Nothing is assigned in these dates yet.</p>)}

      <div ref={scroller} className="wl-rv-scroll">
        <div className="wl-rv-grid" role="grid" aria-label="Workload" style={{ gridTemplateColumns: `minmax(var(--wl-rv-label-w, 200px), var(--wl-rv-label-max, max-content)) repeat(${cols.length}, minmax(88px, 1fr))` }}>
          <div role="row" style={{ display: "contents" }}>
            <div role="columnheader" className="wl-rv-head wl-rv-corner">Person</div>
            {cols.map((c) => (
              <div role="columnheader" key={c.start} className="wl-rv-head" data-today={c.start <= today && today <= c.end}>
                {data.period === "day" ? fmtDay(c.start, { weekday: "short", day: "numeric" }) : `w/c ${fmtDay(c.start, { day: "numeric", month: "short" })}`}
              </div>
            ))}
          </div>
          {data.rows.map((row) => {
            const name = names.get(row.principalId) ?? "Someone";
            return (
              <div role="row" key={row.principalId} style={{ display: "contents" }}>
                <div role="rowheader" className="wl-rv-label">
                  <Person name={name} size="xs" />
                  <small className="wl-wl-num" data-over={row.over}>{h(row.assigned)} / {h(row.available)}</small>
                  {data.canManage && (
                    <button type="button" className="sx-icon-btn sx-icon-btn-xs wl-wl-cap" aria-label={`Capacity of ${name}`} title={`Capacity of ${name}`} onClick={() => setEditing(row.principalId)}>
                      <SlidersHorizontal aria-hidden />
                    </button>
                  )}
                </div>
                {row.cells.map((c) => {
                  const pct = c.available > 0 ? Math.min(100, (c.assigned / c.available) * 100) : c.assigned > 0 ? 100 : 0;
                  const load = c.over ? "over" : c.assigned <= 0 ? "none" : pct >= 85 ? "near" : "ok";
                  const label = `${name}, ${c.start === c.end ? fmtDay(c.start, { weekday: "long", day: "numeric", month: "long" }) : `week of ${fmtDay(c.start, { day: "numeric", month: "long" })}`}: ${h(c.assigned)} assigned of ${h(c.available)} available${c.absentDays ? `, away ${c.absentDays} day${c.absentDays === 1 ? "" : "s"}` : ""}${c.over ? ", over capacity" : ""}`;
                  return (
                    <Popover key={c.start}>
                      <PopoverTrigger className="wl-wl-cell" role="gridcell" aria-label={label} data-over={c.over} data-load={load} data-absent={c.absentDays > 0 && c.available === 0}>
                        <span className="wl-wl-num">{c.assigned > 0 || c.available > 0 ? `${h(c.assigned)} / ${h(c.available)}` : "–"}</span>
                        <span className="wl-wl-bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>
                      </PopoverTrigger>
                      <PopoverContent>
                        {c.recordIds.length === 0 ? <p className="wl-muted">Nothing assigned{c.absentDays ? " · away" : ""}.</p> : (
                          <ul className="wl-wl-list">
                            {c.recordIds.map((id) => {
                              const r = data.records[id];
                              return r ? <li key={id}><button type="button" onClick={() => onOpen(id)}><span className="wl-cell-id">{r.displayId}</span> {r.title}</button></li> : null;
                            })}
                          </ul>
                        )}
                      </PopoverContent>
                    </Popover>
                  );
                })}
              </div>
            );
          })}
          {data.rows.length > 1 && (() => {
            const sum = (k: "assigned" | "available") => data.rows.reduce((a, r) => a + r[k], 0);
            return (
              <div role="row" style={{ display: "contents" }}>
                <div role="rowheader" className="wl-rv-label">
                  <span>Everyone</span>
                  <small className="wl-wl-num">{h(sum("assigned"))} / {h(sum("available"))}</small>
                </div>
                {cols.map((col, i) => {
                  const assigned = data.rows.reduce((a, r) => a + (r.cells[i]?.assigned ?? 0), 0);
                  const available = data.rows.reduce((a, r) => a + (r.cells[i]?.available ?? 0), 0);
                  const pct = available > 0 ? Math.min(100, (assigned / available) * 100) : assigned > 0 ? 100 : 0;
                  const over = assigned > available;
                  const load = over ? "over" : assigned <= 0 ? "none" : pct >= 85 ? "near" : "ok";
                  return (
                    <div key={col.start} role="gridcell" className="wl-wl-cell" data-load={load} data-over={over}
                      aria-label={`Everyone: ${h(assigned)} assigned of ${h(available)} available${over ? ", over capacity" : ""}`}>
                      <span className="wl-wl-num">{assigned > 0 || available > 0 ? `${h(assigned)} / ${h(available)}` : "–"}</span>
                      <span className="wl-wl-bar" aria-hidden><span style={{ width: `${pct}%` }} /></span>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      </div>
      <HScrollBar target={scroller} />

      {editing && (
        <CapacityDialog name={names.get(editing) ?? "Someone"} week={data.capacity[editing] ?? data.defaultCapacity ?? DEFAULT}
          onClose={() => setEditing(null)}
          onSave={async (hours) => {
            const res = await api.saveCapacity({ principalId: editing, hours });
            if (!res.ok) return void toast(res.error ?? "Capacity wasn't saved.", { tone: "danger" });
            toast("Capacity saved.", { tone: "success" });
            setEditing(null);
            onChanged();
          }} />
      )}
      {absenceFor && (
        <AbsenceDialog data={data} who={absenceFor} setWho={setAbsenceFor} names={names} api={api} onClose={() => setAbsenceFor(null)} onChanged={onChanged} />
      )}
    </div>
  );
}

function CapacityDialog({ name, week, onClose, onSave }: { name: string; week: WeekHours; onClose: () => void; onSave: (hours: number[]) => Promise<void> }) {
  const [hours, setHours] = useState<string[]>(week.map(String));
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Capacity of {name}</DialogTitle>
        <DialogDescription>Hours they can work on each weekday.</DialogDescription>
        <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSave(hours.map(Number)); setBusy(false); }}>
          <div className="wl-week-inputs">
            {WEEKDAYS.map((d, i) => (
              <label key={d}>{d}
                <input className="fx-input fx-input-sm" type="number" min={0} max={24} step={0.25} value={hours[i]} required
                  onChange={(e) => setHours((hs) => hs.map((x, j) => (j === i ? e.target.value : x)))} />
              </label>
            ))}
          </div>
          <DialogFooter>
            <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AbsenceDialog({ data, who, setWho, names, api, onClose, onChanged }: {
  data: WorkloadData; who: Id; setWho: (id: Id) => void; names: Map<Id, string>; api: WorkloadApi; onClose: () => void; onChanged: () => void;
}) {
  const [start, setStart] = useState(data.today);
  const [end, setEnd] = useState(data.today);
  const [busy, setBusy] = useState(false);
  const mine = data.absences.filter((a) => a.principalId === who);
  const canPick = data.canManage;
  async function add() {
    setBusy(true);
    const res = await api.addAbsence({ principalId: who, start, end });
    setBusy(false);
    if (!res.ok) return void toast(res.error ?? "The absence wasn't recorded.", { tone: "danger" });
    toast("Absence recorded.", { tone: "success" });
    onChanged();
  }
  async function remove(id: Id) {
    const res = await api.deleteAbsence(id);
    if (!res.ok) return void toast(res.error ?? "The absence wasn't removed.", { tone: "danger" });
    onChanged();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Absences</DialogTitle>
        <DialogDescription>Days away count as no capacity. No reason is recorded.</DialogDescription>
        <form className="wl-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          {canPick && (
            <label className="fx-label">Who
              <Select label="Who" value={who} onChange={setWho} options={data.people.map((p) => ({ id: p.id, label: p.name, person: true }))} />
            </label>
          )}
          <label className="fx-label">First day <input className="fx-input fx-input-sm" type="date" value={start} required onChange={(e) => { setStart(e.target.value); if (e.target.value > end) setEnd(e.target.value); }} /></label>
          <label className="fx-label">Last day <input className="fx-input fx-input-sm" type="date" value={end} min={start} required onChange={(e) => setEnd(e.target.value)} /></label>
          <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy}>{busy ? "Recording…" : "Record absence"}</button>
        </form>
        <h3 className="wl-form-title">{names.get(who) ?? "Someone"}, in this window</h3>
        {mine.length === 0 ? <p className="wl-muted">No absences.</p> : (
          <ul className="wl-absence-list">
            {mine.map((a) => (
              <li key={a.id}>
                {a.start === a.end ? shortDay(a.start) : `${shortDay(a.start)} – ${shortDay(a.end)}`}
                <span className="wl-muted">({daysBetween(a.start, a.end).length} day{a.start === a.end ? "" : "s"})</span>
                {(canPick || who === data.me) && a.id && (
                  <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => void remove(a.id!)}>Remove</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
