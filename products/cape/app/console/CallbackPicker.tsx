"use client";

import { useEffect, useState } from "react";
import { AlarmClock } from "lucide-react";
import { BOOKING_WORDS, CALLBACK_MAX_DAYS, zonedParts } from "@/lib/outbound/callbacks";
import { zoneName } from "../worklist/due-words";
import { bookingDue, CALLBACK_SLOTS, openSlots, type Booking } from "./booking";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Calendar } from "@/packages/brand/react/Calendar";
import { TimeInput } from "@/packages/brand/react/DateField";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Segmented } from "@/packages/brand/react/Filter";
import { Alert } from "@/packages/brand/react/Notice";
import styles from "./CallbackPicker.module.css";

export type CalleeZone = { zone: string; source: "number" | "line"; number: string | null };
const DAY_MS = 86_400_000;
const FIVE_MIN = 5 * 60_000;

/**
 * Plan 03 P5: "Call back later" on the wrap-up — when, in the callee's own time, and who calls: **Me** or **Team**.
 * The zone is the callee's (their number's country; the line's where the country has several zones), read once from
 * `GET /api/agent/callback-zone` and said in words. "They asked for this time" is evidence the dial will carry, so it
 * is never ticked for her. The day is a month grid (Bastian: typing a date took too long), today and the
 * 28 days after it open, then a quick time or a typed one: two clicks for most callbacks, one for the shortcuts.
 * Loaded only when an outcome asks for it.
 */
export default function CallbackPicker({ interactionId, booking, disabled, onChange, loadZone }: {
  interactionId: string; booking: Booking; disabled: boolean;
  /** Merged into the draft's current booking (a late zone read never undoes what she typed meanwhile). */
  onChange: (patch: Partial<Booking>) => void; loadZone: (interactionId: string) => Promise<CalleeZone>;
}) {
  const [zoneFailed, setZoneFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (booking.zone) return;
    let stopped = false;
    setZoneFailed(false);
    loadZone(interactionId).then(found => { if (!stopped) onChange({ zone: found.zone, zoneSource: found.source }); })
      .catch(() => { if (!stopped) setZoneFailed(true); });
    return () => { stopped = true; };
    // Read once per call (and on Retry); the booking's other fields never re-read it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactionId, attempt, booking.zone]);

  const set = (patch: Partial<Booking>) => onChange({ ...patch, refused: null });
  const zone = booking.zone;
  const today = zone ? zonedParts(new Date(now), zone).date : undefined;
  const last = zone ? zonedParts(new Date(now + CALLBACK_MAX_DAYS * DAY_MS), zone).date : undefined;
  const inAnHour = () => { const at = new Date(Math.ceil((now + 60 * 60_000) / FIVE_MIN) * FIVE_MIN); return zonedParts(at, zone!); };
  const tomorrow = () => ({ date: zonedParts(new Date(now + DAY_MS), zone!).date, time: "09:00" });
  const due = bookingDue(booking, now);
  const open = booking.date ? openSlots(booking, booking.date, now) : [];
  const problem = "problem" in due && (due.problem === "past" || due.problem === "too_far") ? BOOKING_WORDS[due.problem] : null;
  const said = booking.refused ? BOOKING_WORDS[booking.refused] : problem;
  const zoneWords = !zone ? (zoneFailed ? "Couldn’t read their time zone." : "Reading their time zone…")
    : booking.zoneSource === "line" ? `The line’s time · ${zoneName(zone)} (their number’s country has several time zones)`
    : `Their time · ${zoneName(zone)} (${zone.replace(/_/g, " ")})`;

  return <fieldset className={styles.picker} disabled={disabled} data-refused={!!said || undefined}>
    <legend className={styles.legend}><AlarmClock size={15} aria-hidden />Call back</legend>
    <p className={styles.zone} data-zone={zone ?? undefined}>{zoneWords}
      {zoneFailed && <Button type="button" size="sm" onClick={() => setAttempt(n => n + 1)}>Retry</Button>}</p>
    <div className={styles.row}>
      <Calendar aria-label="Call back date" size="sm" value={booking.date} today={today} min={today} max={last}
        disabled={!zone} onValueChange={date => set({ date })} />
      <div className={styles.side}>
        <ToggleGroup type="single" label="Call back time" size="sm" className={styles.slots} disabled={!zone || !booking.date}
          items={CALLBACK_SLOTS.map(time => ({ value: time, label: time, disabled: !open.includes(time) }))}
          value={CALLBACK_SLOTS.includes(booking.time) ? booking.time : ""} onValueChange={time => { if (time) set({ time }); }} />
        <div className={styles.line}>
          <Field label="Other time" className={styles.field}><TimeInput size="sm" value={booking.time} disabled={!zone}
            onValueChange={time => set({ time })} /></Field>
          <Button type="button" size="sm" disabled={!zone} onClick={() => set(inAnHour())}>In 1 hour</Button>
          <Button type="button" size="sm" disabled={!zone} onClick={() => set(tomorrow())}>Tomorrow 09:00</Button>
        </div>
        <div className={styles.line}>
          <Segmented label="Who calls back" size="sm" name="callback-owner" options={[{ value: "me", label: "Me" }, { value: "team", label: "Team" }]}
            value={booking.owner} onValueChange={owner => set({ owner: owner as Booking["owner"] })} />
          <Checkbox className={styles.asked} checked={booking.requested} onCheckedChange={requested => set({ requested })} label="They asked for this time" />
        </div>
      </div>
    </div>
    {said && <Alert tone="danger" size="sm" role="note" live="off" className={styles.said}>{said}</Alert>}
  </fieldset>;
}
