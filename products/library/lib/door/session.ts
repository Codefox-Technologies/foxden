/**
 * Signing in at the client door: an address, a code mailed to it, then this browser for `DOOR_DAYS`. There is no
 * password. Nothing here says whether an address has been let in: an unknown one, one past its limit and one with a
 * code on its way are answered alike, and so is every code that does not open.
 */
import { newSessionToken, sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { artifactOrigins } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { doorPeople, doorSessions } from "@/lib/db/schema";
import type { CookieToSet } from "@/lib/outsiders/session";
import { checkCodeIn, normaliseAddress, requestCodeIn } from "@/lib/outsiders/verify";
import { DOOR_PATH, doorOn, letInAs, type DoorPerson } from "./people";

export const DOOR_COOKIE = "library_door";
export const DOOR_DAYS = 14;

export interface DoorVisitor {
  organisationId: string;
  email: string;
  /** The clients they are let in for now: never empty. */
  as: DoorPerson[];
}

/** Lax, so somebody already signed in who follows the link in a mail is not asked again; it is sent to the door alone. */
function doorCookie(value: string, expires: Date): CookieToSet {
  return { name: DOOR_COOKIE, value, options: { path: DOOR_PATH, httpOnly: true, secure: artifactOrigins().rooms.startsWith("https:"), sameSite: "lax", expires } };
}

export async function askDoorCode(db: Db, address: string, now = new Date()): Promise<void> {
  const email = normaliseAddress(address);
  const [person] = email && doorOn() ? await letInAs(db, email) : [];
  if (person) await db.transaction((tx) => requestCodeIn(tx, { kind: "door", address: person.email, organisationId: person.organisationId }, person.email, now));
}

export async function enterDoor(db: Db, address: string, code: string, now = new Date()): Promise<CookieToSet | null> {
  const email = normaliseAddress(address);
  const [person] = email && doorOn() ? await letInAs(db, email) : [];
  if (!person) return null;
  const { organisationId } = person;
  const checked = await checkCodeIn(db, { kind: "door", address: person.email, organisationId }, person.email, code, now);
  if (!checked.ok) return null;
  const token = newSessionToken("ldr_");
  const expiresAt = new Date(now.getTime() + DOOR_DAYS * 86_400_000);
  await db.insert(doorSessions).values({ id: sessionDigest(token), organisationId, email: checked.email, expiresAt });
  await db.update(doorPeople).set({ lastInAt: now }).where(and(eq(doorPeople.organisationId, organisationId), eq(doorPeople.email, checked.email), isNull(doorPeople.shutOutAt)));
  return doorCookie(token, expiresAt);
}

/** Who is at the door with this cookie. Read from the people let in now, so a session outlives nobody's place. */
export async function doorVisitor(db: DbOrTx, token: string | undefined, now = new Date()): Promise<DoorVisitor | null> {
  if (!token || token.length > 200 || !doorOn()) return null;
  const [session] = await db.select({ organisationId: doorSessions.organisationId, email: doorSessions.email }).from(doorSessions).where(and(eq(doorSessions.id, sessionDigest(token)), gt(doorSessions.expiresAt, now)));
  if (!session) return null;
  const as = await letInAs(db, session.email, session.organisationId);
  return as.length ? { ...session, as } : null;
}

export async function leaveDoor(db: Db, token: string | undefined): Promise<CookieToSet> {
  if (token && token.length <= 200) await db.delete(doorSessions).where(eq(doorSessions.id, sessionDigest(token)));
  return doorCookie("", new Date(0));
}

/** Sessions past their end (the delivery lane's sweep). */
export async function sweepDoor(db: DbOrTx, now = new Date()): Promise<number> {
  return (await db.delete(doorSessions).where(lt(doorSessions.expiresAt, now)).returning({ id: doorSessions.id })).length;
}
