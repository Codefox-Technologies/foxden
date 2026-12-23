"use client";

import { useEffect, useState } from "react";
import { BOOKING_WORDS, CALLBACK_MAX_DAYS, zonedParts, type CallbackBookingRefusal, type CallbackRow } from "@/lib/outbound/callbacks";
import { bookingDue, CALLBACK_SLOTS, NEW_BOOKING, openSlots, type Booking } from "../console/booking";
import { zoneName } from "./due-words";
import { unavailableWords } from "./follow-words";
import { callbackWho } from "./types";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Button } from "@/packages/brand/react/controls";
import { Calendar } from "@/packages/brand/react/Calendar";
import { Field } from "@/packages/brand/react/Form";
import { TimeInput } from "@/packages/brand/react/DateField";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import styles from "./FollowUps.module.css";

const REFUSED: Record<string, string> = {
  not_yours: "This is someone else’s own callback. Only they, or a team lead, can move it.",
  closed: "This callback is already closed. It is under Done.",
  being_called: "Someone is calling this callback right now. Try again when the call is over.",
  not_found: "This callback is gone. The list has been read again.",
};

/** The time is the callee's own, in the zone it was booked in. */
export default function RescheduleDialog({ row, onClose, onMoved }: { row: CallbackRow | null; onClose: () => void; onMoved: () => void }) {
  const [booking, setBooking] = useState<Booking>(NEW_BOOKING);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = Date.now();
  useEffect(() => {
    if (!row) return;
    const ahead = Date.parse(row.dueAt) > Date.now() + 60_000;
    const at = zonedParts(ahead ? new Date(row.dueAt) : new Date(), row.zone);
    setBooking({ ...NEW_BOOKING, on: true, date: at.date, time: ahead ? at.time : "", requested: row.requested, zone: row.zone, zoneSource: row.zoneSource });
    setRefused(null);
  }, [row]);
  if (!row) return null;

  const set = (patch: Partial<Booking>) => { setBooking(current => ({ ...current, ...patch })); setRefused(null); };
  const zone = row.zone;
  const today = zonedParts(new Date(now), zone).date, last = zonedParts(new Date(now + CALLBACK_MAX_DAYS * 86_400_000), zone).date;
  const due = bookingDue(booking, now);
  const open = booking.date ? openSlots(booking, booking.date, now) : [];
  const problem = "problem" in due && (due.problem === "past" || due.problem === "too_far") ? BOOKING_WORDS[due.problem] : null;

  async function save() {
    if (!("dueAt" in due) || busy || !row) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/callbacks/${encodeURIComponent(row.id)}/reschedule`, { method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ dueAt: due.dueAt, requested: booking.requested }) });
      if (response.ok) {
        toast(`Callback to ${callbackWho(row)} moved`, { tone: "success", description: `Now due ${booking.date === today ? "today" : booking.date} at ${booking.time}, their time.` });
        onMoved();
        return;
      }
      const code = (await response.json().catch(() => ({})) as { code?: string }).code ?? "";
      const words = BOOKING_WORDS[code as CallbackBookingRefusal] ?? REFUSED[code] ?? unavailableWords(code) ?? "It couldn’t be moved just now. Try again in a moment.";
      setRefused(words);
      toast(`Callback to ${callbackWho(row)} not moved`, { tone: "danger", description: words });
    } catch {
      const words = "Couldn’t reach the server. Check your connection and try again.";
      setRefused(words);
      toast(`Callback to ${callbackWho(row)} not moved`, { tone: "danger", description: words });
    } finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent size="md">
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <DialogTitle>Reschedule the callback to {callbackWho(row)}</DialogTitle>
        <DialogDescription>
          {row.zoneSource === "line" ? `Times are the line’s (${zoneName(zone)}): their number’s country has several time zones.` : `Times are theirs: ${zoneName(zone)} (${zone.replace(/_/g, " ")}).`}
        </DialogDescription>
        <div className={styles.picker}>
          <Calendar aria-label="New date" size="sm" value={booking.date} today={today} min={today} max={last} onValueChange={date => set({ date })} />
          <div className={styles.pickerSide}>
            <ToggleGroup type="single" label="New time" size="sm" className={styles.slots} disabled={!booking.date}
              items={CALLBACK_SLOTS.map(time => ({ value: time, label: time, disabled: !open.includes(time) }))}
              value={CALLBACK_SLOTS.includes(booking.time) ? booking.time : ""} onValueChange={time => { if (time) set({ time }); }} />
            <Field label="Other time"><TimeInput size="sm" value={booking.time} onValueChange={time => set({ time })} /></Field>
            <Checkbox checked={booking.requested} onCheckedChange={requested => set({ requested })} label="They asked for this time" />
          </div>
        </div>
        {(refused ?? problem) && <Alert tone="danger" size="sm" live="polite">{refused ?? problem}</Alert>}
        <DialogFooter>
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!("dueAt" in due)}>Reschedule</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
