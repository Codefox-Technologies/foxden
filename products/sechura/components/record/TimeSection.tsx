"use client";

import { attempt } from "@/lib/ui/attempt";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Select } from "@/packages/brand/react/controls";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FieldDef, Id } from "@/lib/core/types";
import type { BookingView } from "@/lib/core/time/bookings";
import type { TimeEntryView } from "@/lib/core/time/entries";
import type { RecordCardData } from "@/lib/ui/record-card";
import type { TimeCard } from "@/lib/ui/time";
import {
  cancelBookingAction, createBookingAction, deleteTimeEntryAction, loadTimeCardAction, logTimeAction, setTimerAction,
} from "@/app/(work)/time-actions";
import { formatDateTime, formatDuration } from "@codefox/shared/format/index.ts";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { Clock, Play, Square } from "lucide-react";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { FormDateTime } from "@/components/ui/FormDateTime";

/**
 * The timer's state is the server's: the card asks for the viewer's running entry on every load and ticks from
 * its start time, so every tab and device shows the same clock.
 */
export const timeFieldsOf = (data: RecordCardData): FieldDef[] =>
  data.defs.fields.filter((f) => f.type === "time_tracking" && !f.archivedAt);

const elapsed = (from: Date, now: number) => Math.max(0, Math.floor((now - new Date(from).getTime()) / 1000));
const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** `reread`: moves when the card reads itself again (time logged by somebody else, or in another tab). */
export function TimeSection({ data, reread = 0 }: { data: RecordCardData; reread?: number }) {
  const recordId = data.record.id;
  const fields = timeFieldsOf(data);
  const [card, setCard] = useState<TimeCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const confirm = useConfirm();

  useEffect(() => {
    let live = true;
    void attempt(loadTimeCardAction(recordId)).then((res) => {
      if (!live) return;
      if (res.ok && res.data) { setCard(res.data); setError(null); } else setError(res.error ?? "Couldn't load time.");
    });
    return () => { live = false; };
  }, [recordId, tick, reread]);

  const mine = (f: FieldDef) => card?.entries.find((e) => e.running && e.fieldId === f.id && e.principalId === card.me);
  const anyRunning = !!card && fields.some((f) => mine(f));
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyRunning]);

  if (!card) return error ? <LoadFailed what="Time" why={error} onRetry={refresh} /> : <div role="status" aria-label="Loading time"><Skeleton height={58} className="sx-skel-timer" /></div>;
  const canWrite = data.canEdit;

  async function toggle(f: FieldDef, running: boolean) {
    const res = await attempt(setTimerAction({ recordId, field: f.key, running }));
    // Refused, it is read again too: a timer already stopped elsewhere must not go on counting here.
    if (!res.ok) { refresh(); return void toast(res.error ?? "That didn't work.", { tone: "danger" }); }
    if (!running && res.data?.durationS !== null && res.data) toast(`Logged ${formatDuration(res.data.durationS!)} on ${f.name}.`, { tone: "success" });
    setNow(Date.now());
    refresh();
  }

  async function remove(e: TimeEntryView) {
    if (!(await confirm({ title: `Delete this ${formatDuration(e.durationS!)} entry?`, message: "The time comes off the record's total. This can't be undone.", confirmLabel: "Delete" }))) return;
    const res = await attempt(deleteTimeEntryAction({ entryId: e.id }));
    if (!res.ok) return void toast(res.error ?? "That didn't work.", { tone: "danger" });
    refresh();
  }

  const { totals } = card;
  return (
    <div className="wl-section sx-time" data-testid="time-section">
      {fields.map((f) => {
        const run = mine(f);
        const fieldTotal = totals.byField.find((b) => b.fieldKey === f.key);
        return (
          <div key={f.id} className="sx-timer" data-running={run ? "" : undefined} data-testid={`timer-${f.key}`}>
            <span className="sx-timer-icon" aria-hidden><Clock size={16} strokeWidth={1.75} /></span>
            <span className="sx-timer-text">
              <strong>{f.name}</strong>
              <span className="wl-muted">{formatDuration(fieldTotal?.totalS ?? 0, { minutes: true })} logged</span>
            </span>
            <span className="wl-spacer" />
            {run && <span className="sx-timer-clock" role="timer" aria-live="off" data-testid="timer-clock">{formatDuration(elapsed(run.startedAt, now), { style: "clock" })}</span>}
            {canWrite && (run
              ? <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" onClick={() => void toggle(f, false)}><Square size={12} strokeWidth={2.5} aria-hidden />Stop timer</button>
              : <button type="button" className="fx-btn fx-btn-sm" onClick={() => void toggle(f, true)}><Play size={14} strokeWidth={2.25} aria-hidden />Start timer</button>)}
          </div>
        );
      })}
      <div className="wl-muted sx-time-totals" data-testid="time-totals">
        Total {formatDuration(totals.totalS, { minutes: true })} · billable {formatDuration(totals.billableS, { minutes: true })}
        {totals.withSubRecords.totalS !== totals.totalS && <> · with sub-records {formatDuration(totals.withSubRecords.totalS, { minutes: true })}</>}
      </div>

      {card.entries.length ? (
        <ol className="sx-time-entries" aria-label="Time entries">
          {card.entries.map((e) => (
            <li key={e.id} className="sx-time-entry">
              <strong>{e.principalName}</strong>
              <span>{e.running ? "running" : formatDuration(e.durationS!)}</span>
              {fields.length > 1 && <span className="wl-muted">{fields.find((f) => f.id === e.fieldId)?.name}</span>}
              <span className="wl-muted">{formatDateTime(e.startedAt)}</span>
              {!e.billable && <span className="fx-chip fx-chip-quiet">Non-billable</span>}
              {e.note && <span>{e.note}</span>}
              <span className="wl-spacer" />
              {canWrite && e.principalId === card.me && !e.running && (
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" aria-label={`Delete ${formatDuration(e.durationS!)} entry`} onClick={() => void remove(e)}>Delete</button>
              )}
            </li>
          ))}
        </ol>
      ) : <p className="wl-muted sx-time-none">No time logged yet.</p>}

      {canWrite && <LogTimeForm recordId={recordId} fields={fields} onLogged={refresh} />}
      <Bookings data={data} bookings={card.bookings} canWrite={canWrite} onChange={refresh} />
    </div>
  );
}

function LogTimeForm({ recordId, fields, onLogged }: { recordId: Id; fields: FieldDef[]; onLogged: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // A refusal is said in the form, beside what was typed. Escape closes the form, not the card around it.
  const [problem, setProblem] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const shut = () => { setOpen(false); setProblem(null); requestAnimationFrame(() => opener.current?.focus({ preventScroll: true })); };
  if (!open) return <button ref={opener} type="button" className="fx-btn fx-btn-ghost fx-btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}>Log time</button>;
  const today = new Date();

  async function submit(form: HTMLFormElement) {
    const v = new FormData(form);
    const hours = Number(v.get("hours") || 0);
    const minutes = Number(v.get("minutes") || 0);
    const durationS = Math.round(hours) * 3600 + Math.round(minutes) * 60; // whole seconds, never fractional
    const startedAt = new Date(String(v.get("started") ?? ""));
    if (Number.isNaN(startedAt.getTime())) return void setProblem("Pick a date and start time.");
    if (durationS <= 0) return void setProblem("Say how long it took: hours, minutes or both.");
    setBusy(true);
    const res = await attempt(logTimeAction({
      recordId, field: String(v.get("field") ?? fields[0]!.key), startedAt: startedAt.toISOString(), durationS,
      note: String(v.get("note") ?? ""), billable: v.get("billable") === "on",
    }));
    setBusy(false);
    if (!res.ok) return void setProblem(res.error ?? "The time wasn't logged.");
    shut();
    onLogged();
  }

  return (
    <form className="wl-comment-form sx-log-time" aria-label="Log time" onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget); }}
      onChange={() => setProblem(null)} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); } }}>
      <div className="sx-log-grid">
        {fields.length > 1 && (
          <label className="sx-field-label sx-log-wide">Against
            <Select name="field" className="fx-input-sm" aria-label="Against">
              {fields.map((f) => <option key={f.id} value={f.key}>{f.name}</option>)}
            </Select>
          </label>
        )}
        <span className="sx-field-label sx-log-wide">Started<FormDateTime name="started" label="Started" className="fx-input-sm" defaultValue={`${localDate(today)}T${localTime(today)}`} /></span>
        <label className="sx-field-label">Hours<input autoFocus name="hours" type="number" min={0} max={168} step={1} inputMode="numeric" className="fx-input fx-input-sm" aria-label="Hours" placeholder="0" /></label>
        <label className="sx-field-label">Minutes<input name="minutes" type="number" min={0} max={59} step={1} inputMode="numeric" className="fx-input fx-input-sm" aria-label="Minutes" placeholder="0" /></label>
        <label className="sx-field-label sx-log-wide">Note<input name="note" className="fx-input fx-input-sm" aria-label="Note" placeholder="What was it for?" maxLength={2000} /></label>
      </div>
      {problem && <p className="sx-prop-error" role="alert">{problem}</p>}
      <div className="wl-row">
        <label className="wl-row"><input name="billable" type="checkbox" defaultChecked /> Billable</label>
        <span className="wl-spacer" />
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={shut}>Cancel</button>
        <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy}>{busy ? "Logging…" : "Log time"}</button>
      </div>
    </form>
  );
}

function Bookings({ data, bookings, canWrite, onChange }: { data: RecordCardData; bookings: BookingView[]; canWrite: boolean; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);
  // As Log time: refusals in the form, and Escape closes it, not the card.
  const [problem, setProblem] = useState<string | null>(null);
  const confirm = useConfirm();
  const opener = useRef<HTMLButtonElement>(null);
  const shut = () => { setOpen(false); setConflict(null); setProblem(null); requestAnimationFrame(() => opener.current?.focus({ preventScroll: true })); };

  async function submit(form: HTMLFormElement, allowOverlap: boolean) {
    const v = new FormData(form);
    const startsAt = new Date(String(v.get("startsAt")));
    const endsAt = new Date(String(v.get("endsAt")));
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) return void setProblem("Pick a start and an end.");
    setBusy(true);
    const res = await attempt(createBookingAction({
      recordId: data.record.id, principalId: String(v.get("person")), startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString(),
      note: String(v.get("note") ?? ""), allowOverlap,
    }));
    setBusy(false);
    if (res.code === "booking_conflict") return void setConflict(res.error ?? "They're already booked then.");
    if (!res.ok) return void setProblem(res.error ?? "That wasn't booked.");
    shut();
    onChange();
  }

  async function cancel(b: BookingView) {
    if (!(await confirm({ title: `Cancel the booking for ${who(b)}?`, message: `${formatDateTime(b.startsAt)} to ${formatDateTime(b.endsAt)}. This can't be undone.`, confirmLabel: "Cancel booking", cancelLabel: "Keep it" }))) return;
    const res = await attempt(cancelBookingAction({ bookingId: b.id }));
    if (!res.ok) return void toast(res.error ?? "That didn't work.", { tone: "danger" });
    onChange();
  }

  const who = (b: BookingView) => b.resource.kind === "person" ? b.resource.name : b.resource.kind === "record" ? `${b.resource.displayId} ${b.resource.title}` : "A resource you can't see";
  return (
    <div className="wl-section sx-bookings" aria-label="Bookings" data-testid="bookings">
      <h4 className="wl-section-title">Bookings</h4>
      {bookings.length ? (
        <ul className="wl-refs">
          {bookings.map((b) => (
            <li key={b.id} className="wl-row">
              <strong>{who(b)}</strong>
              <span className="wl-muted">{formatDateTime(b.startsAt)} – {formatDateTime(b.endsAt)}</span>
              {b.overlaps && <span className="fx-chip fx-chip-warn">Double-booked</span>}
              {b.note && <span>{b.note}</span>}
              <span className="wl-spacer" />
              {canWrite && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => void cancel(b)}>Cancel</button>}
            </li>
          ))}
        </ul>
      ) : <p className="wl-muted sx-time-none">Nobody is booked on this.</p>}
      {canWrite && !open && <button ref={opener} type="button" className="fx-btn fx-btn-ghost fx-btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}>Book someone</button>}
      {canWrite && open && (
        <form className="wl-comment-form sx-log-time" aria-label="Book someone" onSubmit={(e) => { e.preventDefault(); void submit(e.currentTarget, false); }}
          onChange={() => { setConflict(null); setProblem(null); }} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); shut(); } }}>
          <div className="sx-log-grid">
            <label className="sx-field-label sx-log-wide">Who
              <select autoFocus name="person" className="fx-select fx-input-sm" aria-label="Person" required>
                {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <span className="sx-field-label">From<FormDateTime name="startsAt" label="From" className="fx-input-sm" /></span>
            <span className="sx-field-label">Until<FormDateTime name="endsAt" label="Until" className="fx-input-sm" /></span>
            <label className="sx-field-label sx-log-wide">Note<input name="note" className="fx-input fx-input-sm" aria-label="Booking note" placeholder="Optional" maxLength={2000} /></label>
          </div>
          {conflict && <p role="alert" className="wl-muted">{conflict}</p>}
          {problem && <p className="sx-prop-error" role="alert">{problem}</p>}
          <div className="wl-row">
            <span className="wl-spacer" />
            <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={shut}>Cancel</button>
            {conflict && (
              <button type="button" className="fx-btn fx-btn-sm" disabled={busy}
                onClick={(e) => void submit(e.currentTarget.form!, true)}>Book anyway</button>
            )}
            <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" disabled={busy}>{busy ? "Booking…" : "Book"}</button>
          </div>
        </form>
      )}
    </div>
  );
}
