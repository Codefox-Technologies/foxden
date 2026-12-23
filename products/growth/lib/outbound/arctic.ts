import { pairedPeer } from "@codefox/shared/env";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { bookingDefaultLink } from "@codefox/shared/suite/growth-messages.ts";
import { BOOKING_REF_PARAM } from "@codefox/shared/contracts/growth-arctic.ts";
import { eq, sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { enrolments } from "@/lib/db/schema";
import type { EnrolmentBooking } from "@/lib/db/schema/outbound";
import { linkTokens } from "@/lib/links/secrets";
import { stopFor } from "./engine/stop";
import { practiceArcticDir, practiceArcticFetch, PRACTICE_ARCTIC_ORIGIN } from "./practice-arctic";

/**
 * The link carries a reference signed over the enrolment's id; one this server did not sign names nobody. The engine
 * resolves the link once, when the person's first email is released, and freezes it: a link changed in Arctic later
 * does not change an email already on its way.
 */

const refs = linkTokens("outreach-booking");
const ENROLMENT = /^enr_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;
const ASK_TIMEOUT_MS = 5_000;

export function arcticPeer(e: Env = env()): { origin: string; secret: string } | null {
  const peer = pairedPeer("recall", "GROWTH_ARCTIC_SECRET", e as unknown as Record<string, string | undefined>);
  return peer ? { origin: peer.origin.replace(/\/+$/, ""), secret: peer.secret } : null;
}

export const bookingRef = (enrolmentId: string): string => `${enrolmentId}.${refs.mint([enrolmentId])}`;

/** Null when this server did not sign it. */
export function readBookingRef(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const parts = ref.split(".");
  if (parts.length !== 2) return null;
  const [enrolmentId, signature] = parts as [string, string];
  if (!ENROLMENT.test(enrolmentId) || !SIGNATURE.test(signature)) return null;
  return refs.verify([enrolmentId], signature) ? enrolmentId : null;
}

/** Any reference it carried is replaced. */
export function withBookingRef(url: string, enrolmentId: string): string {
  const u = new URL(url);
  u.searchParams.set(BOOKING_REF_PARAM, bookingRef(enrolmentId));
  return u.toString();
}

let fetchForTests: typeof fetch | null = null;
export function setArcticFetchForTests(f: typeof fetch | null): void {
  fetchForTests = f;
}

export type BookingLinkAnswer = { ok: true; url: string | null } | { ok: false; why: "off" | "unreachable" | "refused" | "unreadable" };

/** The practice Arctic while `ARCTIC_FAKE_DIR` is set, with a secret that signs nothing that leaves. */
export function arcticLink(e: Env = env()): { origin: string; secret: string; practice: string | null } | null {
  const dir = practiceArcticDir(e);
  if (dir) return { origin: PRACTICE_ARCTIC_ORIGIN, secret: "practice-arctic-signs-nothing-that-leaves", practice: dir };
  const peer = arcticPeer(e);
  return peer ? { ...peer, practice: null } : null;
}

const eventAt = (occurredAt: string): Date => {
  const at = new Date(occurredAt);
  return Number.isNaN(at.getTime()) ? new Date() : at;
};

/**
 * A booking with no reference, or one this server did not sign, stops nobody. The same booking said twice changes
 * nothing; another booking replaces the one kept.
 */
export async function meetingBooked(db: Db, event: { subject?: unknown; data: unknown; occurredAt: string }): Promise<"stopped" | "ignored"> {
  const enrolmentId = readBookingRef((event.data as { ref?: string | null }).ref ?? null);
  if (!enrolmentId) return "ignored";
  const at = eventAt(event.occurredAt);
  const meetingId = (event.subject as { meetingId?: unknown } | undefined)?.meetingId;
  await db.transaction(async (tx) => {
    await stopFor(tx, { enrolmentId }, "booked", { userId: null, via: "system" }, { at });
    if (typeof meetingId !== "string" || !meetingId) return;
    const booking: EnrolmentBooking = { meeting_id: meetingId, state: "booked", booked_at: at.toISOString(), starts_at: null, moved_at: null, cancelled_at: null, cancelled_by: null };
    await tx
      .update(enrolments)
      .set({ booking: sql`CASE WHEN ${enrolments.booking} ->> 'meeting_id' = ${meetingId} THEN ${enrolments.booking} ELSE ${JSON.stringify(booking)}::jsonb END` })
      .where(eq(enrolments.id, enrolmentId));
  });
  return "stopped";
}

/**
 * Only the booking it kept; a cancelled booking is never moved again, and an older move never overwrites a newer one.
 * The sequence stays stopped.
 */
export async function bookingChanged(db: Db, event: { subject: unknown; data: unknown; occurredAt: string }, change: "moved" | "cancelled"): Promise<"changed" | "ignored"> {
  const data = event.data as { ref?: string | null; startsAt?: unknown; by?: unknown };
  const enrolmentId = readBookingRef(data.ref ?? null);
  const meetingId = (event.subject as { meetingId?: unknown }).meetingId;
  if (!enrolmentId || typeof meetingId !== "string" || !meetingId) return "ignored";
  const at = eventAt(event.occurredAt).toISOString();
  const startsAt = typeof data.startsAt === "string" && !Number.isNaN(Date.parse(data.startsAt)) ? new Date(data.startsAt).toISOString() : null;
  const by = data.by === "guest" || data.by === "host" ? data.by : null;
  if ((change === "moved" && !startsAt) || (change === "cancelled" && !by)) return "ignored";
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ booking: enrolments.booking, stopReason: enrolments.stopReason, stoppedAt: enrolments.stoppedAt, stoppedVia: enrolments.stoppedVia })
      .from(enrolments)
      .where(eq(enrolments.id, enrolmentId))
      .for("update");
    if (!row) return "ignored";
    let was = row.booking;
    if (!was) {
      // Stopped as booked before Growth kept bookings: the booking Arctic names now is that one.
      if (row.stopReason !== "booked" || row.stoppedVia !== "system") return "ignored";
      was = { meeting_id: meetingId, state: "booked", booked_at: (row.stoppedAt ?? new Date(at)).toISOString(), starts_at: null, moved_at: null, cancelled_at: null, cancelled_by: null };
    }
    if (was.meeting_id !== meetingId || was.state === "cancelled") return "ignored";
    if (change === "moved" && was.moved_at && was.moved_at >= at) return "ignored";
    const next: EnrolmentBooking = change === "moved" ? { ...was, state: "moved", starts_at: startsAt, moved_at: at } : { ...was, state: "cancelled", cancelled_at: at, cancelled_by: by };
    await tx.update(enrolments).set({ booking: next }).where(eq(enrolments.id, enrolmentId));
    return "changed";
  });
}

/** Null: they have none. */
export async function memberBookingLink(email: string): Promise<BookingLinkAnswer> {
  const peer = arcticLink();
  if (!peer) return { ok: false, why: "off" };
  const r = await askPeer(bookingDefaultLink, { v: 1, email: email.trim().toLowerCase() }, { from: "growth", to: "recall", peer,
    timeoutMs: ASK_TIMEOUT_MS, fetchImpl: peer.practice ? practiceArcticFetch(peer.practice) : (fetchForTests ?? undefined) });
  if (r.ok) return { ok: true, url: r.data.url };
  if (r.why === "status") return { ok: false, why: r.status >= 500 || r.status === 408 || r.status === 429 ? "unreachable" : "refused" };
  return { ok: false, why: r.why === "unreadable" ? "unreadable" : "unreachable" };
}

