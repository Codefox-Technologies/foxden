/**
 * Someone coming back to a room's open link (0090). An open link
 * takes an address as it is typed, so an address can never be the way back in: whoever typed it would become that
 * person. What brings someone back is something their browser holds: at their first join the room's link sets a
 * cookie of its own (`library_return`, `Path=/r/<the room's link>`, `HttpOnly`, `SameSite=Lax` so it is sent when the
 * link is followed from a mail or a chat), holding nothing but a random reference. The row it names
 * (`share_sessions`, under a digest no visit cookie shares, so it is never a visit) says which invitation is theirs,
 * and arriving at the room's link with it leads to their own link. Without it they are a newcomer.
 *
 * It lasts `RETURN_DAYS`, and stops with the invitation: a revoked link, a blocked domain, a link made again or a
 * room that no longer takes an open link is not led to.
 */
import { newSessionToken, sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, shareSessions } from "@/lib/db/schema";
import { cookieAt, roomPath, type CookieToSet } from "@/lib/outsiders/session";
import { tokenHash } from "./aliases";
import { isBlocked } from "./domains";
import type { InviteeRow } from "./invitees";
import { roomLinkBox } from "./link-box";
import type { RoomRow } from "./rooms";

export const RETURN_COOKIE = "library_return";
export const RETURN_DAYS = 180;

/** The row's key: a digest a visit's cookie never has (lib/outsiders/session.ts digests the bare token), so this reference opens no visit. */
const digest = (reference: string) => sessionDigest(`return:${reference}`);

/** Remembers, at the room's own link, which invitation this browser was given. Answers the cookie to set. */
export async function rememberJoiner(tx: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, invitee: Pick<InviteeRow, "id">, joinToken: string, now = new Date()): Promise<CookieToSet> {
  const reference = newSessionToken("lrt_");
  const expiresAt = new Date(now.getTime() + RETURN_DAYS * 86_400_000);
  await tx.insert(shareSessions).values({ id: digest(reference), organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, expiresAt, email: null, passwordOk: false });
  const visit = cookieAt(roomPath(joinToken), reference, expiresAt);
  return { name: RETURN_COOKIE, value: reference, options: { ...visit.options, sameSite: "lax" } };
}

/** The link of their own a returning browser is led to, or null: the reference is unknown, another room's or past its end, or the invitation it names no longer opens. */
export async function returningLink(db: DbOrTx, room: RoomRow, reference: string | undefined, now = new Date()): Promise<string | null> {
  if (!reference || reference.length > 200 || !room.openLink) return null;
  const [row] = await db
    .select({ invitee: invitees })
    .from(shareSessions)
    .innerJoin(invitees, and(eq(invitees.organisationId, shareSessions.organisationId), eq(invitees.id, shareSessions.inviteeId)))
    .where(and(eq(shareSessions.id, digest(reference)), eq(shareSessions.organisationId, room.organisationId), eq(shareSessions.roomId, room.id), gt(shareSessions.expiresAt, now), eq(invitees.roomId, room.id), isNull(invitees.revokedAt)));
  if (!row || !row.invitee.unverified || !row.invitee.tokenSealed || isBlocked(room, row.invitee.email)) return null;
  try {
    const token = roomLinkBox.decryptSecret(row.invitee.tokenSealed);
    return tokenHash(token) === row.invitee.tokenHash ? token : null;
  } catch {
    return null;
  }
}
