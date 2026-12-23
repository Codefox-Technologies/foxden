"use server";

import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import { withReadSnapshot } from "@/lib/db/tx";
import type { BookingView } from "@/lib/core/time/bookings";
import type { TimeEntryView } from "@/lib/core/time/entries";
import { addBooking, addTimeEntry, loadTimeCard, removeBooking, removeTimeEntry, setTimer, type TimeCard } from "@/lib/ui/time";
import { toUiError, type UiState } from "@/lib/ui/run";

const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const ID = z.string().uuid();
const INSTANT = z.string().min(1).max(40);
const BAD = { error: "That request wasn't understood." } as const;

export async function loadTimeCardAction(recordId: string): Promise<UiState<TimeCard>> {
  const p = ID.safeParse(recordId);
  if (!p.success) return { error: "That record doesn't exist or you can't see it.", code: "not_found" };
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadTimeCard(tx, actor, p.data)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function setTimerAction(input: unknown): Promise<UiState<TimeEntryView>> {
  const p = z.object({ recordId: ID, field: KEY, running: z.boolean() }).safeParse(input);
  if (!p.success) return BAD;
  return setTimer(await requirePageActor(), p.data);
}

export async function logTimeAction(input: unknown): Promise<UiState<TimeEntryView>> {
  const p = z.object({
    recordId: ID, field: KEY, startedAt: INSTANT, durationS: z.number().int(),
    note: z.string().max(4000).optional(), billable: z.boolean().optional(),
  }).safeParse(input);
  if (!p.success) return BAD;
  return addTimeEntry(await requirePageActor(), p.data);
}

export async function deleteTimeEntryAction(input: unknown): Promise<UiState<void>> {
  const p = z.object({ entryId: ID }).safeParse(input);
  if (!p.success) return BAD;
  return removeTimeEntry(await requirePageActor(), p.data);
}

export async function createBookingAction(input: unknown): Promise<UiState<BookingView>> {
  const p = z.object({
    recordId: ID, principalId: ID, startsAt: INSTANT, endsAt: INSTANT,
    note: z.string().max(4000).optional(), allowOverlap: z.boolean().optional(),
  }).safeParse(input);
  if (!p.success) return BAD;
  const { principalId, ...rest } = p.data;
  return addBooking(await requirePageActor(), { ...rest, resource: { principalId } });
}

export async function cancelBookingAction(input: unknown): Promise<UiState<void>> {
  const p = z.object({ bookingId: ID }).safeParse(input);
  if (!p.success) return BAD;
  return removeBooking(await requirePageActor(), p.data);
}
