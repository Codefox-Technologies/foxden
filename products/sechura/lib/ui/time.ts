import type { Actor } from "@/lib/access/actor";
import { cancelBooking, createBooking, listBookings, type BookingView, type CreateBookingInput } from "@/lib/core/time/bookings";
import {
  deleteTimeEntry, listTimeEntries, logTime, recordTimeTotals, startTimer, stopTimer,
  type LogTimeInput, type RecordTimeTotals, type TimeEntryView,
} from "@/lib/core/time/entries";
import { myWeek, type MyWeek } from "@/lib/core/time/week";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import { runCommand, type UiState } from "./run";

/** A record the actor can't read is `not_found`; each write is exactly one lib/core/time command. */
export interface TimeCard {
  /** Whose running timer the card's buttons drive, and whose entries they may remove. */
  me: Id;
  entries: TimeEntryView[]; totals: RecordTimeTotals; bookings: BookingView[];
}

export async function loadTimeCard(tx: Tx, actor: Actor, recordId: Id): Promise<TimeCard> {
  return {
    me: actor.principal.id,
    entries: await listTimeEntries(tx, actor, recordId),
    totals: await recordTimeTotals(tx, actor, recordId),
    bookings: await listBookings(tx, actor, recordId),
  };
}

export function loadMyWeek(tx: Tx, actor: Actor, weekStart?: string): Promise<MyWeek> {
  return myWeek(tx, actor, weekStart ? { weekStart } : {});
}

export function setTimer(actor: Actor, input: { recordId: Id; field: string; running: boolean }): Promise<UiState<TimeEntryView>> {
  return runCommand(actor, (ctx) => (input.running ? startTimer : stopTimer)(ctx, { recordId: input.recordId, field: input.field }));
}

export function addTimeEntry(actor: Actor, input: LogTimeInput): Promise<UiState<TimeEntryView>> {
  return runCommand(actor, (ctx) => logTime(ctx, input));
}

export function removeTimeEntry(actor: Actor, input: { entryId: Id }): Promise<UiState<void>> {
  return runCommand(actor, (ctx) => deleteTimeEntry(ctx, input));
}

export function addBooking(actor: Actor, input: CreateBookingInput): Promise<UiState<BookingView>> {
  return runCommand(actor, (ctx) => createBooking(ctx, input));
}

export function removeBooking(actor: Actor, input: { bookingId: Id }): Promise<UiState<void>> {
  return runCommand(actor, (ctx) => cancelBooking(ctx, input));
}
