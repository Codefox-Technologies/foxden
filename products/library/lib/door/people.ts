/**
 * Who may come in at the client door. Fennec decides who may let somebody in, and says whom; nothing else writes here,
 * so an address typed in a chat, a booking or an open room link never lets anybody in.
 */
import { DOOR_PEOPLE_MAX, type DoorLetIn, type DoorLetInAnswer, type DoorRead, type DoorReadAnswer, type DoorShutOut, type DoorShutOutAnswer } from "@codefox/shared/suite/client-door-messages.ts";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { artifactOrigins, email as mailConfig, fennecPeer } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { audit, doorPeople, doorSessions, invitees, organisations, pages, rooms, shares, spaces, users } from "@/lib/db/schema";
import type { DoorApp } from "./apps";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { normaliseAddress } from "@/lib/outsiders/verify";

export const DOOR_PATH = "/r/_c";
export const doorAddress = () => `${artifactOrigins().rooms}${DOOR_PATH}`;

/** The door is there while Customers is connected: nobody can be let in without it. */
export const doorOn = () => fennecPeer() !== null;

/** The apps with a sign-in of their own for clients, ended with the door's. */
const TOLD_OF_AN_END: readonly DoorApp[] = [
  "communications",
  "sechura",
];

export type DoorPerson = typeof doorPeople.$inferSelect;

const live = isNull(doorPeople.shutOutAt);
/** Held for a change to one address, so letting in and shutting out take turns. */
const lockAddress = (tx: Tx, organisationId: string, email: string) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`door:${organisationId}:${email}`}, 0))`);

const known = async (db: DbOrTx, organisationId: string) => (await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, organisationId))).length > 0;

async function note(tx: Tx, organisationId: string, by: string | null, action: string, id: string, detail: Record<string, unknown>): Promise<void> {
  const [actor] = by ? await tx.select({ id: users.id }).from(users).where(and(eq(users.organisationId, organisationId), sql`lower(${users.email}) = ${by.toLowerCase()}`, eq(users.kind, "person"))).limit(1) : [];
  await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: actor?.id ?? null, action, subjectKind: "door_person", subjectId: id, detail });
}

const said = (p: DoorPerson) => ({ id: p.id, contactId: p.contactId, name: p.name, email: p.email, by: p.letInBy, at: p.letInAt.toISOString(), lastInAt: p.lastInAt?.toISOString() ?? null });

export async function doorOf(db: Db, ask: DoorRead): Promise<DoorReadAnswer | null> {
  if (!(await known(db, ask.orgId))) return null;
  const people = await db.select().from(doorPeople).where(and(eq(doorPeople.organisationId, ask.orgId), eq(doorPeople.companyId, ask.companyId), live)).orderBy(doorPeople.name, doorPeople.id).limit(DOOR_PEOPLE_MAX);
  return { address: doorAddress(), mail: mailConfig() !== null, people: people.map(said) };
}

/** Lets one person in for one client, and mails them the address. Pressed twice, the second changes nothing and mails nobody. */
export async function letIn(db: Db, ask: DoorLetIn): Promise<DoorLetInAnswer | null> {
  if (!(await known(db, ask.orgId))) return null;
  const email = normaliseAddress(ask.contact.email);
  // Without mail no code can reach them, so nobody could come in.
  if (!mailConfig()) return { state: "no_mail" };
  if (!email) return { state: "bad_address" };
  return db.transaction(async (tx) => {
    await lockAddress(tx, ask.orgId, email);
    const [already] = await tx.select().from(doorPeople).where(and(eq(doorPeople.organisationId, ask.orgId), eq(doorPeople.companyId, ask.company.id), eq(doorPeople.email, email), live));
    if (already) return { state: "in", person: said(already) };
    const [made] = await tx
      .insert(doorPeople)
      .values({ id: newId("drp"), organisationId: ask.orgId, companyId: ask.company.id, companyName: ask.company.name, contactId: ask.contact.id, name: ask.contact.name, email, letInBy: ask.by.name })
      .returning();
    await enqueueDelivery(tx, "library.deliver.email.door-invite", { organisationId: ask.orgId, personId: made!.id }, { idempotencyKey: `door-invite:${made!.id}` });
    await note(tx, ask.orgId, ask.by.email, "door.let_in", made!.id, { companyId: ask.company.id, contactId: ask.contact.id });
    return { state: "in", person: said(made!) };
  });
}

/**
 * What one address holds of its own: its named room invitations and the pages sent to it. All of it, or one client's
 * space's while they are still let in for another client.
 */
async function endOwnLinks(tx: Tx, person: DoorPerson, everything: boolean, now: Date): Promise<{ rooms: number; pages: number }> {
  const here = everything
    ? sql`true`
    : sql`${spaces.linkedRecordId} = ${person.companyId}`;
  const inRooms = tx.select({ id: rooms.id }).from(rooms).innerJoin(spaces, and(eq(spaces.organisationId, rooms.organisationId), eq(spaces.id, rooms.spaceId))).where(and(eq(rooms.organisationId, person.organisationId), here));
  const onPages = tx.select({ id: pages.id }).from(pages).innerJoin(spaces, and(eq(spaces.organisationId, pages.organisationId), eq(spaces.id, pages.spaceId))).where(and(eq(pages.organisationId, person.organisationId), here));
  const [invitations, sent] = [
    await tx.update(invitees).set({ revokedAt: now }).where(and(eq(invitees.organisationId, person.organisationId), eq(invitees.email, person.email), isNull(invitees.revokedAt), inArray(invitees.roomId, inRooms))).returning({ id: invitees.id }),
    await tx.update(shares).set({ revokedAt: now, revokedWhy: "revoked" }).where(and(eq(shares.organisationId, person.organisationId), eq(shares.kind, "email"), eq(shares.email, person.email), isNull(shares.revokedAt), inArray(shares.pageId, onPages))).returning({ id: shares.id }),
  ];
  return { rooms: invitations.length, pages: sent.length };
}

async function shut(tx: Tx, person: DoorPerson, by: { email: string; name: string } | null, now: Date): Promise<{ rooms: number; pages: number } | null> {
  await lockAddress(tx, person.organisationId, person.email);
  const done = await tx.update(doorPeople).set({ shutOutAt: now, shutOutBy: by?.name ?? null }).where(and(eq(doorPeople.id, person.id), live)).returning({ id: doorPeople.id });
  if (!done.length) return null;
  const elsewhere = await tx.select({ id: doorPeople.id }).from(doorPeople).where(and(eq(doorPeople.organisationId, person.organisationId), eq(doorPeople.email, person.email), live)).limit(1);
  if (!elsewhere.length) await tx.delete(doorSessions).where(and(eq(doorSessions.organisationId, person.organisationId), eq(doorSessions.email, person.email)));
  const ended = await endOwnLinks(tx, person, !elsewhere.length, now);
  for (const app of TOLD_OF_AN_END) await enqueueDelivery(tx, "library.deliver.door.ended", { app, organisationId: person.organisationId, companyId: person.companyId, email: person.email }, { idempotencyKey: `door-ended:${app}:${person.id}` });
  await note(tx, person.organisationId, by?.email ?? null, "door.shut_out", person.id, { companyId: person.companyId, contactId: person.contactId, ...ended });
  return ended;
}

export async function shutOut(db: Db, ask: DoorShutOut, now = new Date()): Promise<DoorShutOutAnswer | null> {
  if (!(await known(db, ask.orgId))) return null;
  return db.transaction(async (tx) => {
    // The company as well as the person: a colleague who owns one client shuts out nobody of another's.
    const [person] = await tx.select().from(doorPeople).where(and(eq(doorPeople.id, ask.personId), eq(doorPeople.organisationId, ask.orgId), eq(doorPeople.companyId, ask.companyId)));
    const ended = person ? await shut(tx, person, ask.by, now) : null;
    return ended ? { state: "out", ...ended } : { state: "already" };
  });
}

/** An Owner's stop in Admin (lib/shares/outside-shares.ts). */
export async function shutOutFromAdmin(tx: Tx, personId: string, by: { email: string; name: string | null }, now: Date): Promise<boolean> {
  const [person] = await tx.select().from(doorPeople).where(and(eq(doorPeople.id, personId), live));
  return !!person && (await shut(tx, person, { email: by.email, name: by.name ?? by.email }, now)) !== null;
}

/** Two clients made one in Fennec: their people go along. Somebody let in for both is let in once. */
export async function mergeDoor(tx: Tx, organisationId: string, from: string, into: { id: string; name: string }, now: Date): Promise<void> {
  await tx.update(doorPeople).set({ shutOutAt: now }).where(and(eq(doorPeople.organisationId, organisationId), eq(doorPeople.companyId, from), live, inArray(doorPeople.email, tx.select({ email: doorPeople.email }).from(doorPeople).where(and(eq(doorPeople.organisationId, organisationId), eq(doorPeople.companyId, into.id), live)))));
  await tx.update(doorPeople).set({ companyId: into.id, companyName: into.name }).where(and(eq(doorPeople.organisationId, organisationId), eq(doorPeople.companyId, from), live));
}

/** A client deleted in Fennec: nobody could shut its people out there any more, so they are shut out now. */
export async function closeDoor(tx: Tx, organisationId: string, companyId: string, now: Date): Promise<void> {
  for (const person of await tx.select().from(doorPeople).where(and(eq(doorPeople.organisationId, organisationId), eq(doorPeople.companyId, companyId), live)).orderBy(doorPeople.email)) await shut(tx, person, null, now);
}

/** Who this address is let in as, the newest first: one line for each client. */
export const letInAs = (db: DbOrTx, email: string, organisationId?: string): Promise<DoorPerson[]> =>
  db.select().from(doorPeople).where(and(eq(doorPeople.email, email), live, ...(organisationId ? [eq(doorPeople.organisationId, organisationId)] : []))).orderBy(desc(doorPeople.letInAt), desc(doorPeople.id));
