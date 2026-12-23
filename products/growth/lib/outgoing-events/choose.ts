import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { destinationEvents, destinationPosts, destinations, type DestinationKind } from "@/lib/db/schema";
import { EVENT_DAILY_CAP } from "@/lib/destinations/posts";
import { DESTINATION_REFUSE } from "@/lib/destinations/words";
import { CATALOGUE, EVENT_TYPES, isEventType, takes, type EventType } from "./catalogue";
import { EVENTS_REFUSE } from "./words";

/**
 * Which events post to a destination, and what each says about a person. Widening what leaves the company (choosing
 * events, turning email addresses on, the day's limit) is for a person who can manage Growth, on the destination's
 * page, never a tool or an agent. Narrowing it is open to anyone who can use Growth and never held.
 * A save whose fingerprint no longer matches what the page showed is refused.
 */

export const CAP_MIN = 1_000;
export const CAP_MAX = 500_000;
export const STOP_MAX = 20;

/** A person who can manage, never an agent. */
export function chooseRefusal(by: Pick<User, "role" | "kind">): string | null {
  if (by.kind === "agent") return EVENTS_REFUSE.chooseAgent;
  return canManage(by) ? null : EVENTS_REFUSE.choose;
}

/**
 * What the page drew, as one string: every type offered, its version and whom it names, the person block, the types
 * chosen and the day's limit. So a save from a page drawn before a Stop is refused, and a stopped event is never
 * chosen again without being seen.
 */
export function eventsFingerprint(kind: DestinationKind, carriesEmail: boolean, chosen: readonly string[] = [], cap: number = EVENT_DAILY_CAP): string {
  const drawn = EVENT_TYPES.map((t) => [t, CATALOGUE[t].v, CATALOGUE[t].person, takes(kind, t)]);
  return createHash("sha256")
    .update(JSON.stringify({ kind, carriesEmail, drawn, chosen: [...chosen].sort(), cap }))
    .digest("hex")
    .slice(0, 32);
}

/** A type the catalogue no longer names is left out. */
export async function chosenEvents(dbx: DbOrTx, destinationId: string): Promise<Array<{ type: EventType; chosenAt: Date }>> {
  const rows = await dbx.select({ type: destinationEvents.eventType, at: destinationEvents.chosenAt }).from(destinationEvents).where(eq(destinationEvents.destinationId, destinationId));
  const at = new Map(rows.map((r) => [r.type, r.at]));
  return EVENT_TYPES.filter((t) => at.has(t)).map((t) => ({ type: t, chosenAt: at.get(t)! }));
}

const rowOf = async (dbx: DbOrTx, id: string) => (await dbx.select().from(destinations).where(eq(destinations.id, id)).limit(1))[0] ?? null;

const typesOf = (raw: unknown): string[] | null => {
  const list = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : null;
  if (!list || !list.every((t) => typeof t === "string")) return null;
  return [...new Set(list as string[])];
};

export interface SaveEventsInput {
  types: unknown;
  carriesEmail: unknown;
  cap: unknown;
  fingerprint: unknown;
}

/**
 * The Edit events form's Save, for a person who can manage, in one transaction. A type a channel may not take, an
 * unknown type, a limit out of range or a stale fingerprint refuses the whole save.
 */
export async function saveDestinationEvents(
  db: Db,
  by: User,
  destinationId: string,
  input: SaveEventsInput,
): Promise<Refused | { added: EventType[]; removed: EventType[]; carriesEmail: boolean; cap: number }> {
  const refused = chooseRefusal(by);
  if (refused) return { error: refused };
  const dest = await rowOf(db, destinationId);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  const types = typesOf(input.types ?? []);
  if (!types) return { error: EVENTS_REFUSE.unknown(String(input.types)) };
  const unknown = types.find((t) => !isEventType(t));
  if (unknown) return { error: EVENTS_REFUSE.unknown(unknown) };
  if ((types as EventType[]).some((t) => !takes(dest.kind, t))) return { error: EVENTS_REFUSE.channel };
  const carriesEmail = input.carriesEmail === true || input.carriesEmail === "on" || input.carriesEmail === "true" || input.carriesEmail === "id_and_email";
  const cap = typeof input.cap === "number" ? input.cap : typeof input.cap === "string" && /^\s*[\d,]+\s*$/.test(input.cap) ? Number(input.cap.replace(/[\s,]/g, "")) : NaN;
  if (!Number.isInteger(cap) || cap < CAP_MIN || cap > CAP_MAX) return { error: EVENTS_REFUSE.cap };

  const now = new Date();
  return db.transaction(async (tx): Promise<Refused | { added: EventType[]; removed: EventType[]; carriesEmail: boolean; cap: number }> => {
    // What the page drew, against the destination as it stands now, under its lock: two saves never both pass. NO KEY
    // UPDATE, which excludes another save or a Stop but not the KEY SHARE an act's queued post takes through its foreign
    // key, so no act queues behind a save (the second read's S-L2).
    const [locked] = await tx.select().from(destinations).where(eq(destinations.id, destinationId)).for("no key update");
    if (!locked) return { error: DESTINATION_REFUSE.notFound };
    const chosenNow = (await chosenEvents(tx, destinationId)).map((c) => c.type);
    if (input.fingerprint !== eventsFingerprint(locked.kind, locked.carriesEmail, chosenNow, locked.eventDailyCap)) return { error: EVENTS_REFUSE.stale };
    const before = new Set(chosenNow);
    const want = new Set(types as EventType[]);
    const added = EVENT_TYPES.filter((t) => want.has(t) && !before.has(t));
    const removed = EVENT_TYPES.filter((t) => before.has(t) && !want.has(t));
    if (added.length) await tx.insert(destinationEvents).values(added.map((t) => ({ destinationId, eventType: t, chosenBy: by.id, chosenAt: now }))).onConflictDoNothing();
    if (removed.length) await tx.delete(destinationEvents).where(and(eq(destinationEvents.destinationId, destinationId), inArray(destinationEvents.eventType, removed)));
    const actor = { type: "user" as const, id: by.id };
    if (added.length || removed.length) {
      await writeAudit(tx, {
        actor,
        action: "destination.events_changed",
        targetType: "destination",
        targetId: destinationId,
        meta: { kind: dest.kind, added: added.length, removed: removed.length, added_types: added.join(",") || null, removed_types: removed.join(",") || null, chosen: want.size, with_email: carriesEmail },
      });
    }
    if (carriesEmail !== dest.carriesEmail) await switchEmail(tx, by, dest, carriesEmail, now);
    if (cap !== dest.eventDailyCap) {
      await tx.update(destinations).set({ eventDailyCap: cap, updatedBy: by.id, updatedAt: now }).where(eq(destinations.id, destinationId));
      await writeAudit(tx, { actor, action: "destination.event_cap_changed", targetType: "destination", targetId: destinationId, meta: { cap, before: dest.eventDailyCap } });
    }
    return { added, removed, carriesEmail, cap };
  });
}

/**
 * Takes event types off a destination, for anyone who can use Growth: stopping is never held. An unknown type refuses
 * the stop.
 */
export async function stopDestinationEvents(
  db: Db,
  by: User,
  destinationId: string,
  rawTypes: unknown,
): Promise<Refused | { stopped: EventType[]; notChosen: EventType[]; events: EventType[] }> {
  const dest = await rowOf(db, destinationId);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  const types = typesOf(rawTypes);
  if (!types || types.length === 0 || types.length > STOP_MAX) return { error: EVENTS_REFUSE.tooMany };
  const unknown = types.find((t) => !isEventType(t));
  if (unknown) return { error: EVENTS_REFUSE.unknown(unknown) };
  return db.transaction(async (tx) => {
    // The destination's lock, as a save takes it: a save in flight sees this stop, or this stop waits for the save. NO
    // KEY UPDATE, so an act queuing posts to the destination neither waits for it nor makes it wait.
    await tx.select({ id: destinations.id }).from(destinations).where(eq(destinations.id, destinationId)).for("no key update");
    const gone = await tx
      .delete(destinationEvents)
      .where(and(eq(destinationEvents.destinationId, destinationId), inArray(destinationEvents.eventType, types)))
      .returning({ type: destinationEvents.eventType });
    const stopped = EVENT_TYPES.filter((t) => gone.some((g) => g.type === t));
    if (stopped.length) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.events_stopped", targetType: "destination", targetId: destinationId, meta: { kind: dest.kind, stopped: stopped.length, types: stopped.join(",") } });
    }
    const events = (await chosenEvents(tx, destinationId)).map((c) => c.type);
    return { stopped, notChosen: (types as EventType[]).filter((t) => !stopped.includes(t)), events };
  });
}

/**
 * Turns email addresses on or off for a destination's event posts. On is for a person who can manage; off is
 * anyone's, and takes the address out of every post still waiting at once, so off means off now.
 */
export async function setCarriesEmail(db: Db, by: User, destinationId: string, on: boolean): Promise<Refused | { changed: boolean }> {
  if (on) {
    const refused = chooseRefusal(by);
    if (refused) return { error: refused };
  }
  const dest = await rowOf(db, destinationId);
  if (!dest) return { error: DESTINATION_REFUSE.notFound };
  if (dest.carriesEmail === on) return { changed: false };
  await db.transaction((tx) => switchEmail(tx, by, dest, on, new Date()));
  return { changed: true };
}

async function switchEmail(tx: DbOrTx, by: User, dest: { id: string; kind: DestinationKind }, on: boolean, now: Date): Promise<void> {
  await tx.update(destinations).set({ carriesEmail: on, carriesEmailBy: by.id, carriesEmailAt: now, updatedBy: by.id, updatedAt: now }).where(eq(destinations.id, dest.id));
  if (!on) await stripAddresses(tx, dest);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "destination.carries_email_changed", targetType: "destination", targetId: dest.id, meta: { kind: dest.kind, on } });
}

/** An email-shaped word at the start of a line: where a channel's line names the person (`./catalogue.ts`). */
const LEADING_ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\s/;
const PERSON_TYPES = EVENT_TYPES.filter((t) => CATALOGUE[t].person === "yes");

/**
 * In one transaction: a type a channel may not take, an unknown type, a limit out of range or a stale fingerprint
 * refuses the whole save.
 */
async function stripAddresses(tx: DbOrTx, dest: { id: string; kind: DestinationKind }): Promise<void> {
  const waiting = and(eq(destinationPosts.destinationId, dest.id), eq(destinationPosts.source, "event"), inArray(destinationPosts.state, ["queued", "sending"]), inArray(destinationPosts.eventType, PERSON_TYPES));
  if (dest.kind === "webhook") {
    await tx.update(destinationPosts).set({ body: sql`(${destinationPosts.body}::jsonb #- '{contact,email}')::text` }).where(and(waiting, sql`${destinationPosts.body} IS NOT NULL`));
    return;
  }
  const rows = await tx.select({ id: destinationPosts.id, body: destinationPosts.body }).from(destinationPosts).where(waiting);
  for (const row of rows) {
    if (row.body === null) continue;
    const body = stripLine(dest.kind, row.body);
    if (body !== row.body) await tx.update(destinationPosts).set({ body }).where(eq(destinationPosts.id, row.id));
  }
}

/** A Slack or Teams body with the address its line starts with said as Someone. */
export function stripLine(kind: "slack" | "teams" | "webhook", raw: string): string {
  const fix = (text: unknown) => (typeof text === "string" ? text.replace(LEADING_ADDRESS, "Someone ") : text);
  const body = JSON.parse(raw) as Record<string, unknown>;
  if (kind === "slack") {
    const b = body as { text?: string; blocks?: Array<{ type: string; text?: { text?: string } }> };
    b.text = fix(b.text) as string;
    const section = b.blocks?.find((x) => x.type === "section");
    if (section?.text) section.text.text = fix(section.text.text) as string;
  } else if (kind === "teams") {
    const card = (body as { attachments?: Array<{ content?: { body?: Array<{ text?: string }> } }> }).attachments?.[0]?.content?.body?.[0];
    if (card) card.text = fix(card.text) as string;
  }
  return JSON.stringify(body);
}
