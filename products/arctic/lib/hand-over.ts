import "server-only";
import type { HandOverAnswer, Holdings } from "@codefox/shared/contracts/hand-over.ts";
import { removals } from "./access";
import { recordActivity } from "./activity";
import { getDb } from "./db";

/**
 * A link keeps its address and hours and is answered from its new host's calendar. A meeting already booked
 * stays in the leaver's calendar: moving it would send the guest a cancellation and a new invitation. It is
 * counted, and the answer says so.
 */

interface Person {
  id: string;
  org_id: string;
  kind: string;
  deactivated_at: string | null;
}

async function personById(userId: string): Promise<Person | null> {
  const db = getDb();
  if (!db) return null;
  const [row] = await db<Person[]>`select id, org_id, kind, deactivated_at from users where id = ${userId} limit 1`;
  return row ?? null;
}

async function counts(userId: string, now: Date): Promise<{ links: number; meetings: number }> {
  const db = getDb()!;
  const [row] = await db<{ links: number; meetings: number }[]>`
    select (select count(*)::int from booking_types where user_id = ${userId}) as links,
           (select count(*)::int from bookings where user_id = ${userId} and status = 'confirmed' and ends_at > ${now.toISOString()}) as meetings`;
  return row!;
}

export async function holdingsOf(userId: string, now = new Date()): Promise<Holdings | null> {
  const who = await personById(userId);
  if (!who) return null;
  const held = await counts(userId, now);
  // The org's last admin, whom the fold keeps on (`people-fold.ts`).
  const kept = !who.deactivated_at && ((await removals().catch(() => null))?.has(userId) ?? false);
  return {
    person: who.deactivated_at ? "off" : kept ? "kept" : "on",
    holdings: [
      { kind: "booking_links", count: held.links, private: 0, left: null },
      { kind: "meetings", count: held.meetings, private: 0, left: "guests_would_be_told" },
    ],
  };
}

/** The receiver must be an active person of the same organisation, or nothing moves. */
export async function handOver(input: { person: string; to: string }, now = new Date()): Promise<HandOverAnswer["moved"] | { error: "unknown_receiver" }> {
  const db = getDb();
  const [from, to] = await Promise.all([personById(input.person), personById(input.to)]);
  if (!db || !from || !to || to.deactivated_at || to.kind !== "person" || to.org_id !== from.org_id) return { error: "unknown_receiver" };
  const rows = await db`update booking_types set user_id = ${to.id}, updated_at = arctic_now() where user_id = ${from.id} returning id`;
  const moved = rows.length;
  // Foxden Admin's act, so no Arctic actor. The subject is the colleague who has them now.
  if (moved) await recordActivity({ orgId: from.org_id, action: "booking_link.handed_over", actorId: null, subjectType: "user", subjectId: to.id });
  const { meetings } = await counts(from.id, now);
  return [
    { kind: "booking_links", moved, private: 0, left: 0, reason: null },
    { kind: "meetings", moved: 0, private: 0, left: meetings, reason: "guests_would_be_told" },
  ];
}
