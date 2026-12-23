/**
 * Opening a room link (`/r/<token>/`, design §11.3): who the person holding it is, and
 * what they are asked before anything about the room is shown.
 *
 * 1. The link: an invitee's (live, not revoked), a room's join link while self-invitation is on, or a
 *    preview (0044, lib/rooms/links.ts: the room as one invitee sees it, or as a visitor who has just
 *    arrived (0046), for 30 minutes, recording nothing; it asks no code). Anything else, a revoked link, an invitee whose domain has since been
 *    blocked, every link of a deleted room (0044) and every link of a room nobody has published (a draft,
 *    or one an agent holds) included, is the same 404, which says nothing about any room.
 * 2. The room's expiry: past it, the link says the room has closed, naming only the organisation.
 * 3. Verification: a code to the invitee's own address. A link names one person and anyone holding it could
 *    open it, so a browser that has not shown it is theirs is asked (Bastian: a link forwarded
 *    inside the client opened the room and every visit was put down to the person it was made for). Once per
 *    browser (`PROVED_DAYS`), or once per visit where the room asks on every visit (lib/outsiders/session.ts,
 *    `Path=/r/<token>`). Not asked where nothing can be mailed, nor of an address typed at an open link
 *    (`invitees.unverified`), which nobody showed was theirs: the link alone opens those, as before.
 * 4. Only then the room, each item through lib/rooms/deliver.ts.
 */
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { invitees, rooms } from "@/lib/db/schema";
import { readVisitIn, type Visit } from "@/lib/outsiders/session";
import { requestCodeIn, type CodeAsked } from "@/lib/outsiders/verify";
import { maskAddress } from "@/lib/shares/visit";
import { isOutsideToken } from "@/lib/outside/host";
import { tokenHash } from "./aliases";
import { isAllowed, isBlocked } from "./domains";
import type { InviteeRow } from "./invitees";
import { previewByToken, previewEnded } from "./links";
import { organisationName, roomIsOut, type RoomRow } from "./rooms";

export type RoomVisit =
  /** `ended`: a preview whose 30 minutes are over, which says so (it names nothing of the room); otherwise the 404 that says nothing. */
  | { step: "gone"; ended?: true }
  /** Past its closing day. `room` is for the page's look alone (its accent and logo): the page still names only the organisation. */
  | { step: "closed"; organisation: string; room: RoomRow }
  /** The room's own link: `open` (0090) lets in anyone who says who they are; otherwise an allowed domain's people, their address checked with a code. */
  | { step: "join"; room: RoomRow; organisation: string; mail: boolean; open: boolean }
  | {
      step: "verify";
      room: RoomRow;
      invitee: InviteeRow;
      organisation: string;
      mail: boolean;
      masked: string;
      /** The room asks on every visit; otherwise once on each browser. */
      everyVisit: boolean;
      /** Someone else at the company holding this link may come in as themselves (a room for its domains). */
      join: boolean;
    }
  | {
      step: "open";
      room: RoomRow;
      invitee: InviteeRow;
      organisation: string;
      visit: Visit | null;
      reader: { id: string; email: string };
      /**
       * A preview (0044): its manager sees what this invitee sees, until it ends, or (0046, `as` null) what a
       * visitor who has just arrived sees, the invitee only standing in. Nothing it does is recorded.
       */
      preview: { expiresAt: Date; as: string | null } | null;
    };

export const roomClosed = (room: Pick<RoomRow, "expiresAt">, now: Date) => !!room.expiresAt && room.expiresAt <= now;

/** An invitee by their link, live or not, with their room; null for no such link. */
async function inviteeByToken(db: DbOrTx, token: string): Promise<{ invitee: InviteeRow; room: RoomRow } | null> {
  if (!isOutsideToken(token)) return null;
  const [row] = await db.select({ invitee: invitees, room: rooms }).from(invitees).innerJoin(rooms, and(eq(rooms.organisationId, invitees.organisationId), eq(rooms.id, invitees.roomId))).where(eq(invitees.tokenHash, tokenHash(token)));
  return row ?? null;
}

/** How long a browser that showed a link is its person's stays shown, where the room does not ask on every visit. */
export const PROVED_DAYS = 30;

/**
 * Whether this person's link asks for a code before it opens: always where the room asks on every visit, and
 * wherever mail can be sent for an address somebody checked or an owner named (not one typed at an open link).
 */
export const asksCode = (room: Pick<RoomRow, "verifyEveryVisit">, invitee: Pick<InviteeRow, "unverified">, mail: boolean) => room.verifyEveryVisit || (mail && !invitee.unverified);

/** How long a passed code keeps this browser in, for `passStepIn`. */
export const provedFor = (room: Pick<RoomRow, "verifyEveryVisit">) => (room.verifyEveryVisit ? undefined : PROVED_DAYS * 86_400_000);

export async function visitRoom(db: DbOrTx, token: string, cookie: string | undefined, now = new Date()): Promise<RoomVisit> {
  const found = await inviteeByToken(db, token);
  if (!found) {
    if (!isOutsideToken(token)) return { step: "gone" };
    const [room] = await db.select().from(rooms).where(and(eq(rooms.joinTokenHash, tokenHash(token)), or(eq(rooms.selfInvite, true), eq(rooms.openLink, true)), isNull(rooms.deletedAt), isNull(rooms.held), or(isNotNull(rooms.publishedAt), isNull(rooms.opensOnPublish))));
    if (!room) {
      const preview = await previewByToken(db, token, now);
      if (!preview) return (await previewEnded(db, token, now)) ? { step: "gone", ended: true } : { step: "gone" };
      if (isBlocked(preview.room, preview.invitee.email)) return { step: "gone" };
      const organisation = await organisationName(db, preview.room.organisationId);
      if (roomClosed(preview.room, now)) return { step: "closed", organisation, room: preview.room };
      return { step: "open", room: preview.room, invitee: preview.invitee, organisation, visit: null, reader: { id: preview.invitee.id, email: preview.invitee.email }, preview: { expiresAt: preview.preview.expiresAt, as: preview.as } };
    }
    const organisation = await organisationName(db, room.organisationId);
    if (roomClosed(room, now)) return { step: "closed", organisation, room };
    return { step: "join", room, organisation, mail: mailConfig() !== null, open: !!room.openLink };
  }
  const { invitee, room } = found;
  // A held room (0068), and a draft nobody has published, do nothing until a person publishes them: their links answer as unknown ones.
  if (invitee.revokedAt || room.deletedAt || !roomIsOut(room) || isBlocked(room, invitee.email)) return { step: "gone" };
  const organisation = await organisationName(db, room.organisationId);
  if (roomClosed(room, now)) return { step: "closed", organisation, room };
  const visit = await readVisitIn(db, { kind: "room", roomId: room.id, inviteeId: invitee.id, organisationId: room.organisationId }, cookie, now);
  const mail = mailConfig() !== null;
  if (asksCode(room, invitee, mail) && visit?.email !== invitee.email)
    return { step: "verify", room, invitee, organisation, mail, masked: maskAddress(invitee.email), everyVisit: room.verifyEveryVisit, join: mail && !room.openLink && room.selfInvite };
  return { step: "open", room, invitee, organisation, visit, reader: { id: invitee.id, email: visit?.email ?? invitee.email }, preview: null };
}

/**
 * How a visitor's page reads the gate: before a gated item the sources are asked about any gap, except on a
 * room previewed as a visitor (0046), whose gate is a newcomer's, every step still to take.
 */
export function gateOptionsFor(v: Extract<RoomVisit, { step: "open" }>): { reconcile: true } | { visitor: { id: string; email: string } } {
  return v.preview && v.preview.as === null ? { visitor: { id: v.invitee.id, email: v.invitee.email } } : { reconcile: true };
}

/** The open visit behind a link and its cookie, or null: every file, image and frame route asks it again. */
export async function openVisit(db: DbOrTx, token: string, cookie: string | undefined, now = new Date()): Promise<Extract<RoomVisit, { step: "open" }> | null> {
  const v = await visitRoom(db, token, cookie, now);
  return v.step === "open" ? v : null;
}

/** What a join link answers an address it does not take: the same for a blocked domain and one not allowed, so the page lists nobody's domains. */
export const NOT_OPEN_TO = "This room is not open to that address. Ask the person who sent you here to invite you.";

/**
 * The code a company-domain room's join link mails to a newcomer's work address, when an allowed domain covers it.
 * Only on a room whose way in is its domains: an open room's link mails nobody a code, whatever domains the room
 * still lists from before it was opened (it would let anyone holding the link send mail to addresses at them).
 */
export async function requestJoinCode(db: Db, v: Extract<RoomVisit, { step: "join" }>, address: string, now = new Date()): Promise<CodeAsked> {
  if (v.open || !v.room.selfInvite || !isAllowed(v.room, address)) return { ok: false, reason: "invalid", message: NOT_OPEN_TO };
  return db.transaction((tx) => requestCodeIn(tx, { kind: "room", roomId: v.room.id, inviteeId: null, organisationId: v.room.organisationId }, address, now));
}

export const UNCHECKED_ADDRESS = "This room now checks each visitor's address, and yours was never checked. Ask the person who sent you the link to invite you by name.";

/**
 * The code a room that checks addresses on every visit mails to the invitee's own address. Never to an address given
 * at an open link (0090, `invitees.unverified`): nobody showed it is theirs, so mailing it would let anyone holding
 * the room's link send mail to any address they type. Such a person is told to ask for an invitation by name. A room
 * cannot be open to anyone and check addresses at once (lib/rooms/rooms.ts `OPEN_AND_CHECKED`); this is for a room
 * that was open once and checks addresses now.
 */
export async function requestVisitCode(db: Db, v: Extract<RoomVisit, { step: "verify" }>, now = new Date()): Promise<CodeAsked> {
  if (v.invitee.unverified) return { ok: false, reason: "invalid", message: UNCHECKED_ADDRESS };
  return db.transaction((tx) => requestCodeIn(tx, { kind: "room", roomId: v.room.id, inviteeId: v.invitee.id, organisationId: v.room.organisationId }, v.invitee.email, now));
}

/** A live invitee by id, in a live room (published, not held, not closed, not deleted), for the frame routes, which have no cookie (lib/rooms/frames.ts). */
export async function liveInvitee(db: DbOrTx, organisationId: string, inviteeId: string, now = new Date()): Promise<{ invitee: InviteeRow; room: RoomRow } | null> {
  const [row] = await db
    .select({ invitee: invitees, room: rooms })
    .from(invitees)
    .innerJoin(rooms, and(eq(rooms.organisationId, invitees.organisationId), eq(rooms.id, invitees.roomId)))
    .where(and(eq(invitees.organisationId, organisationId), eq(invitees.id, inviteeId), isNull(invitees.revokedAt), isNull(rooms.deletedAt)));
  if (!row || !roomIsOut(row.room) || roomClosed(row.room, now) || isBlocked(row.room, row.invitee.email)) return null;
  return row;
}
