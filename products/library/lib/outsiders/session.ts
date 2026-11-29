/**
 * An outsider's visit (design §8.4, §11.3, §16): what a password or a code has let them in to, so they are
 * not asked again on every page load. The cookie holds an opaque token, the row (`share_sessions`, 0021)
 * only its digest (`sessionDigest`, the shared session's), bound to one share, or to one room invitee
 * (0023), and expiring after `LIBRARY_SHARE_VISIT_HOURS`, whatever the browser keeps.
 *
 * The cookie is the link's alone: `Path=/r/<scope>` (a share's is `/r/_s/<token>`, an invitee's
 * `/r/<token>`), `HttpOnly`, `Secure`
 * wherever the outsider's origin is https, and `SameSite=Strict`. The proxy takes the member's session
 * cookie off every `/r/` request (lib/outside/host.ts), and nothing outside `/r/` reads this one.
 */
import { newSessionToken, sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { and, eq, gt, lt, type SQL } from "drizzle-orm";
import { artifactOrigins, shareSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { shareSessions } from "@/lib/db/schema";

export const VISIT_COOKIE = "library_visit";

/** The path a share link's pages, files and actions live under, which is its cookie's scope. */
export const sharePath = (token: string) => `/r/_s/${token}`;

/** The path a room invitee's pages live under, which is their visit cookie's scope. */
export const roomPath = (token: string) => `/r/${token}`;

/** Whose visit it is: a share's, or one invitee's in a room. */
export type VisitScope = { kind: "share"; id: string; organisationId: string } | { kind: "room"; roomId: string; inviteeId: string; organisationId: string };

const shareScope = (share: { id: string; organisationId: string }): VisitScope => ({ kind: "share", id: share.id, organisationId: share.organisationId });

const inScope = (scope: VisitScope): SQL =>
  scope.kind === "share" ? eq(shareSessions.shareId, scope.id) : and(eq(shareSessions.roomId, scope.roomId), eq(shareSessions.inviteeId, scope.inviteeId))!;

export interface Visit {
  email: string | null;
  passwordOk: boolean;
}

export interface CookieToSet {
  name: string;
  value: string;
  options: { path: string; httpOnly: true; secure: boolean; sameSite: "strict" | "lax"; expires: Date };
}

/** The visit's cookie at this path. Secure wherever outsiders are served over https. */
export function cookieAt(path: string, value: string, expires: Date): CookieToSet {
  return { name: VISIT_COOKIE, value, options: { path, httpOnly: true, secure: artifactOrigins().rooms.startsWith("https:"), sameSite: "strict", expires } };
}

/** The live visit behind a cookie, in this scope only; null for one unknown, another scope's or expired. */
export async function readVisitIn(db: DbOrTx, scope: VisitScope, token: string | undefined, now = new Date()): Promise<Visit | null> {
  if (!token || token.length > 200) return null;
  const [row] = await db
    .select({ email: shareSessions.email, passwordOk: shareSessions.passwordOk })
    .from(shareSessions)
    .where(and(eq(shareSessions.id, sessionDigest(token)), inScope(scope), eq(shareSessions.organisationId, scope.organisationId), gt(shareSessions.expiresAt, now)));
  return row ?? null;
}

/** The live visit behind a cookie, for this share only; null for one unknown, another share's or expired. */
export const readVisit = (db: DbOrTx, share: { id: string; organisationId: string }, token: string | undefined, now = new Date()): Promise<Visit | null> =>
  readVisitIn(db, shareScope(share), token, now);

/**
 * What a passed step adds to the visit: the visit the cookie names, when it is this scope's and live, or
 * a new one. Answers the cookie to set (a new visit's, or the same one again), at `path`.
 */
export async function passStepIn(db: DbOrTx, scope: VisitScope, path: string, current: string | undefined, step: { email: string } | { passwordOk: true }, now = new Date()): Promise<CookieToSet> {
  const change = "email" in step ? { email: step.email } : { passwordOk: true };
  if (current && (await readVisitIn(db, scope, current, now))) {
    const [row] = await db.update(shareSessions).set(change).where(eq(shareSessions.id, sessionDigest(current))).returning({ expiresAt: shareSessions.expiresAt });
    if (row) return cookieAt(path, current, row.expiresAt);
  }
  const token = newSessionToken("lsv_");
  const expiresAt = new Date(now.getTime() + shareSettings().visitTtlMs);
  const owner = scope.kind === "share" ? { shareId: scope.id } : { roomId: scope.roomId, inviteeId: scope.inviteeId };
  await db.insert(shareSessions).values({ id: sessionDigest(token), organisationId: scope.organisationId, ...owner, expiresAt, email: null, passwordOk: false, ...change });
  return cookieAt(path, token, expiresAt);
}

/** A passed step on a share link (its cookie at `/r/_s/<token>`). */
export const passStep = (
  db: DbOrTx,
  share: { id: string; organisationId: string },
  linkToken: string,
  current: string | undefined,
  step: { email: string } | { passwordOk: true },
  now = new Date(),
): Promise<CookieToSet> => passStepIn(db, shareScope(share), sharePath(linkToken), current, step, now);

/** Visits a day past their end (the delivery lane's sweep). */
export async function sweepVisits(db: DbOrTx, now = new Date()): Promise<number> {
  const gone = await db.delete(shareSessions).where(lt(shareSessions.expiresAt, new Date(now.getTime() - 86_400_000))).returning({ id: shareSessions.id });
  return gone.length;
}
