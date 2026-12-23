import { arcticBookingLinkRequestSchema, BOOKING_REF_PARAM } from "@codefox/shared/contracts/growth-arctic.ts";
import { SUITE_EVENT_VERSION, validateSuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { bookingDefaultLink } from "@codefox/shared/suite/growth-messages.ts";
import { env, type Env } from "@/lib/config/env";
import { practiceDoor, type PracticeAnswer } from "@/lib/practice-door";
import type { Db } from "@/lib/db/client";

/**
 * The practice Arctic (`ARCTIC_FAKE_DIR`, the preview and the demo), answered inside Growth's own process from a
 * folder: no key, no network. A box with a real link refuses the switch (`lib/config/env.ts`). With the switch off, a
 * link the practice made is never put in an email.
 */

const fs = () => process.getBuiltinModule("node:fs");
const join = (...parts: string[]) => process.getBuiltinModule("node:path").join(...parts);

export const PRACTICE_ARCTIC_ORIGIN = "https://practice-arctic.invalid";
export const isPracticeArcticUrl = (url: string | null | undefined): boolean => Boolean(url && url.startsWith(`${PRACTICE_ARCTIC_ORIGIN}/`));

export interface PracticeArcticMember {
  slug: string;
  title: string;
}

export interface PracticeArcticBooking {
  meetingId: string;
  bookingTypeId: string;
  ref: string | null;
  madeAt: string;
  startsAt: string;
  movedAt: string | null;
  cancelledAt: string | null;
}

export interface PracticeArcticBook {
  bookings: Record<string, PracticeArcticBooking>;
}

export function writePracticeArcticMembers(dir: string, members: Record<string, PracticeArcticMember>): void {
  fs().mkdirSync(dir, { recursive: true });
  fs().writeFileSync(join(dir, "members.json"), JSON.stringify(members));
}

function readMembers(dir: string): Record<string, PracticeArcticMember> {
  const file = join(dir, "members.json");
  return fs().existsSync(file) ? (JSON.parse(fs().readFileSync(file, "utf8")) as Record<string, PracticeArcticMember>) : {};
}

export function readPracticeArcticBook(dir: string): PracticeArcticBook {
  const file = join(dir, "book.json");
  return fs().existsSync(file) ? { bookings: {}, ...(JSON.parse(fs().readFileSync(file, "utf8")) as Partial<PracticeArcticBook>) } : { bookings: {} };
}

function writeBook(dir: string, book: PracticeArcticBook): void {
  fs().mkdirSync(dir, { recursive: true });
  const part = join(dir, `book.json.${process.pid}.part`);
  fs().writeFileSync(part, JSON.stringify(book));
  fs().renameSync(part, join(dir, "book.json"));
}

export function practiceArcticAnswer(dir: string, message: string, body: unknown): PracticeAnswer {
  if (message !== bookingDefaultLink.name) return { status: 404, body: { error: "unknown_message" } };
  const r = arcticBookingLinkRequestSchema.safeParse(body);
  if (!r.success) return { status: 400, body: { error: "invalid_body" } };
  const member = readMembers(dir)[r.data.email];
  return { status: 200, body: member ? { url: `${PRACTICE_ARCTIC_ORIGIN}/book/${member.slug}`, title: member.title } : { url: null, title: null } };
}

export const practiceArcticFetch = (dir: string): typeof fetch => practiceDoor(PRACTICE_ARCTIC_ORIGIN, "Arctic", (message, data) => practiceArcticAnswer(dir, message, data));

/** The practice Arctic's folder, or null. */
export const practiceArcticDir = (e: Pick<Env, "ARCTIC_FAKE_DIR"> = env()): string | null => e.ARCTIC_FAKE_DIR ?? null;

/** Booked once per link and time. */
export async function practiceArcticBook(db: Db, link: string, at: { madeAt: Date; startsAt: Date }, handle: (db: Db, event: { data: unknown; occurredAt: string }) => Promise<unknown>): Promise<string | { error: string }> {
  const dir = practiceArcticDir();
  if (!dir) return { error: PRACTICE_ARCTIC_WORDS.off };
  if (!isPracticeArcticUrl(link)) return { error: "That is not a link of the practice Arctic." };
  const url = new URL(link);
  const slug = url.pathname.replace(/^\/book\//, "");
  const ref = url.searchParams.get(BOOKING_REF_PARAM);
  const book = readPracticeArcticBook(dir);
  const n = Object.keys(book.bookings).length + 1;
  const meetingId = `m_practice${String(n).padStart(4, "0")}`;
  const bookingTypeId = `bt_practice_${slug.replace(/[^A-Za-z0-9]/g, "")}`;
  const checked = validateSuiteEvent({ v: SUITE_EVENT_VERSION, id: `evt_booked_${meetingId}`, type: "arctic.meeting.booked", product: "arctic", occurredAt: at.madeAt.toISOString(), orgId: null, subject: { meetingId, bookingTypeId }, data: { ref } });
  if (!checked.ok) throw new Error(`the practice Arctic's booking: ${checked.error}`);
  book.bookings[meetingId] = { meetingId, bookingTypeId, ref, madeAt: at.madeAt.toISOString(), startsAt: at.startsAt.toISOString(), movedAt: null, cancelledAt: null };
  writeBook(dir, book);
  await handle(db, checked.event);
  return meetingId;
}

/** A cancelled booking stays cancelled: a second change is refused. */
export async function practiceArcticChange(
  db: Db,
  meetingId: string,
  change: { movedTo: Date; at: Date } | { cancelledAt: Date; by?: "guest" | "host" },
  handle: (db: Db, event: { subject: unknown; data: unknown; occurredAt: string }, change: "moved" | "cancelled") => Promise<unknown>,
): Promise<boolean> {
  const dir = practiceArcticDir();
  if (!dir) return false;
  const book = readPracticeArcticBook(dir);
  const b = book.bookings[meetingId];
  if (!b || b.cancelledAt) return false;
  const moved = "movedTo" in change;
  const at = moved ? change.at : change.cancelledAt;
  const bookingTypeId = b.bookingTypeId;
  const checked = moved
    ? validateSuiteEvent({ v: SUITE_EVENT_VERSION, id: `evt_moved_${meetingId}_${change.movedTo.getTime()}`, type: "arctic.meeting.moved", product: "arctic", occurredAt: at.toISOString(), orgId: null, subject: { meetingId }, data: { bookingTypeId, ref: b.ref, startsAt: change.movedTo.toISOString() } })
    : validateSuiteEvent({ v: SUITE_EVENT_VERSION, id: `evt_cancelled_${meetingId}`, type: "arctic.meeting.cancelled", product: "arctic", occurredAt: at.toISOString(), orgId: null, subject: { meetingId }, data: { bookingTypeId, ref: b.ref, by: change.by ?? "guest" } });
  if (!checked.ok) throw new Error(`the practice Arctic's change: ${checked.error}`);
  if (moved) Object.assign(b, { startsAt: change.movedTo.toISOString(), movedAt: at.toISOString() });
  else b.cancelledAt = at.toISOString();
  writeBook(dir, book);
  await handle(db, checked.event, moved ? "moved" : "cancelled");
  return true;
}

export const PRACTICE_ARCTIC_WORDS = {
  off: "The practice Arctic is not on here.",
  linked: "Linked to the practice Arctic of this demo, kept inside this app: its booking links open nowhere, its bookings are made up, and nothing is sent to any other server.",
};
