/**
 * Who gets into a room (design §11.3): each invitee has a link of their own, `/r/<token>/`, so every visit
 * is attributable to an invitation. A link identifies the invitation used, not the person reading: a
 * forwarded link reads as the original invitee, which verification on every visit closes (lib/rooms/visitor.ts).
 *
 * - The token is 32 random bytes (43 characters), looked up by its SHA-256. From 0044 it is also kept sealed
 *   (lib/rooms/links.ts), so the room's managers can copy it again; it is mailed sealed for the queue
 *   (lib/outsiders/secrets.ts) when the room sends it.
 * - Links the old data room minted are 22 characters and are matched the same way, by their digest.
 * - A blocked domain always wins: no invitation is made at one, and an invitee at a domain blocked after
 *   they were invited is shut out at their next view.
 * - Anyone at an allowed domain may invite themselves, when the owner switches that on: they verify
 *   their address with a code, and are given a link of their own (`joinRoom`). An address whose
 *   invitation was revoked is not let back in that way.
 * - Revoking stops a link at once; making a new link for someone stops the one before it.
 */
import { randomBytes } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { email as mailConfig, shareSettings } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { invitees, roomEvents, rooms, shareSessions, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { sealForMail } from "@/lib/outsiders/secrets";
import { overLimit, recordAttempt } from "@/lib/outsiders/ratelimit";
import { normaliseAddress } from "@/lib/outsiders/verify";
import type { Viewer } from "@/lib/spaces/access";
import { tokenHash } from "./aliases";
import { notify } from "@/lib/notifications/notify";
import { addable, planInvites, type InvitePlan } from "./invite-plan";
import { roomLinkBox, sealLink } from "./link-box";
import { isAllowed, isBlocked } from "./domains";
import { OPEN_JOINS_WORDS, openJoinsOf } from "./open-link-limit";
import { recordRoom, requireOut, requireRoomManager, roomIsOut, roomLink, RoomRefusal, type RoomRow } from "./rooms";

export type InviteeRow = typeof invitees.$inferSelect;

/** A link of its own: 32 random bytes, base64url, 43 characters (the old room minted 16, 22 characters). */
export const mintRoomToken = () => randomBytes(32).toString("base64url");
const mint = mintRoomToken;

const clean = (s: string | null | undefined, max: number) => {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
};

/**
 * Queues one invitation mail. The key is the invitee and their link, so one link is queued once; a link sent again
 * (`sendInvitations`, the same link each time) passes the moment of that send, or the queue would drop it as the
 * first send's duplicate.
 */
export async function mailInvitation(tx: DbOrTx, room: Pick<RoomRow, "organisationId">, inviteeId: string, token: string, sentAt?: Date): Promise<void> {
  const key = `room-invite:${inviteeId}:${tokenHash(token).slice(0, 16)}${sentAt ? `:${sentAt.getTime()}` : ""}`;
  await enqueueDelivery(tx, "library.deliver.email.room-invite", { organisationId: room.organisationId, inviteeId, sealed: sealForMail(token) }, { idempotencyKey: key });
}

export interface NewInvitee {
  name: string;
  email: string;
  company?: string | null;
  role?: string | null;
  /** The Fennec contact they were suggested as, from the room's deal. */
  fennecContactId?: string | null;
  /** Mail them their link (needs email); otherwise the link is only shown, to be sent some other way. */
  send: boolean;
}

export type Invited = { inviteeId: string; link: string; mailed: boolean };

/** Invites one person: their own link, shown once, and mailed when asked and mail is set up. */
export async function invite(db: Db, viewer: Viewer, roomId: string, input: NewInvitee): Promise<Invited> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  requireOut(room);
  const email = normaliseAddress(input.email);
  if (!email) throw new RoomRefusal("Enter their email address.");
  const name = clean(input.name, 120);
  if (!name) throw new RoomRefusal("Enter their name: it is how the room greets them and how their visits are named.");
  if (isBlocked(room, email)) throw new RoomRefusal(`${email.split("@")[1]} is on this room's blocked domains, so no one there can be invited.`);
  if (input.send && !mailConfig()) throw new RoomRefusal("This Vulpes is not set up to send email. Make the link without sending it, and send it some other way.");
  const [already] = await db.select({ id: invitees.id }).from(invitees).where(and(eq(invitees.roomId, room.id), eq(invitees.email, email), isNull(invitees.revokedAt)));
  if (already) throw new RoomRefusal(`${email} is already invited. Make them a new link from their row if theirs is lost.`);
  const token = mint();
  const id = newId("inv");
  await db.transaction(async (tx) => {
    await tx.insert(invitees).values({ id, organisationId: room.organisationId, roomId: room.id, tokenHash: tokenHash(token), tokenSealed: sealLink(token), name, email, company: clean(input.company, 120), role: clean(input.role, 80), fennecContactId: clean(input.fennecContactId, 120), invitedBy: viewer.id, sentAt: input.send ? new Date() : null });
    if (input.send) await mailInvitation(tx, room, id, token);
    await recordRoom(tx, viewer, "room.invited", room.id, { inviteeId: id, email, sent: input.send });
  });
  return { inviteeId: id, link: roomLink(token), mailed: input.send };
}

async function managedInvitee(db: DbOrTx, viewer: Viewer, inviteeId: string): Promise<{ room: RoomRow; invitee: InviteeRow }> {
  const [invitee] = await db.select().from(invitees).where(and(eq(invitees.id, inviteeId), eq(invitees.organisationId, viewer.organisationId)));
  if (!invitee) throw new RoomRefusal("That invitation does not exist.");
  const { room } = await requireRoomManager(db, viewer, invitee.roomId);
  return { room, invitee };
}

/** Stops one person's link at once. Their visits stay on record. */
export async function revokeInvitee(db: Db, viewer: Viewer, inviteeId: string): Promise<void> {
  const { room, invitee } = await managedInvitee(db, viewer, inviteeId);
  if (invitee.revokedAt) return;
  await db.transaction(async (tx) => {
    await tx.update(invitees).set({ revokedAt: new Date(), revokedBy: viewer.id }).where(eq(invitees.id, invitee.id));
    await recordRoom(tx, viewer, "room.revoked", room.id, { inviteeId: invitee.id });
  });
}

/** A new link for someone already invited: the one before stops at once. Shown once, and mailed when asked. */
export async function newInviteeLink(db: Db, viewer: Viewer, inviteeId: string, opts: { send: boolean }): Promise<Invited> {
  const { room, invitee } = await managedInvitee(db, viewer, inviteeId);
  requireOut(room);
  if (invitee.revokedAt) throw new RoomRefusal("That invitation was revoked. Invite them again.");
  if (isBlocked(room, invitee.email)) throw new RoomRefusal(`${invitee.email.split("@")[1]} is on this room's blocked domains.`);
  if (opts.send && !mailConfig()) throw new RoomRefusal("This Vulpes is not set up to send email. Make the link without sending it.");
  const token = mint();
  await db.transaction(async (tx) => {
    await tx.update(invitees).set({ tokenHash: tokenHash(token), tokenSealed: sealLink(token), legacyToken: false, ...(opts.send ? { sentAt: new Date() } : {}) }).where(eq(invitees.id, invitee.id));
    // The link before is cut off, and so is every browser that held it: its visits, and the reference an open link
    // gave a returning browser (./returning.ts), which would otherwise lead it to the new link.
    await tx.delete(shareSessions).where(and(eq(shareSessions.organisationId, invitee.organisationId), eq(shareSessions.inviteeId, invitee.id)));
    if (opts.send) await mailInvitation(tx, room, invitee.id, token);
    await recordRoom(tx, viewer, "room.new_link", room.id, { inviteeId: invitee.id, sent: opts.send });
  });
  return { inviteeId: invitee.id, link: roomLink(token), mailed: opts.send };
}

export interface InviteeListItem {
  id: string;
  name: string;
  email: string;
  company: string | null;
  role: string | null;
  selfInvited: boolean;
  /** Came in by an open room link (0090): the address is as they gave it. */
  unverified: boolean;
  invitedBy: string | null;
  createdAt: Date;
  firstSeenAt: Date | null;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  legacyToken: boolean;
  blocked: boolean;
  /** Whether a manager can copy the link again (made from 0044 on); never the link itself (lib/rooms/links.ts). */
  copyable: boolean;
  /** When it was last mailed, and last copied (0044). */
  sentAt: Date | null;
  linkCopiedAt: Date | null;
  /** Came by an open link and never got past the join: the room was never served to them at their own link, and nothing of theirs is recorded (`removeUnopenedJoiners` removes exactly these). */
  neverArrived: boolean;
}

/** The room's invitations, live first, each with who made it. */
export async function listInvitees(db: DbOrTx, viewer: Viewer, room: RoomRow): Promise<InviteeListItem[]> {
  const rows = await db
    .select({ i: invitees, by: users.name })
    .from(invitees)
    .leftJoin(users, and(eq(users.organisationId, invitees.organisationId), eq(users.id, invitees.invitedBy)))
    .where(and(eq(invitees.organisationId, viewer.organisationId), eq(invitees.roomId, room.id)))
    // People added at once share a moment: their names keep the order steady.
    .orderBy(asc(invitees.createdAt), asc(invitees.name));
  const never = new Set(((await db.execute(sql`SELECT i.id FROM invitees i WHERE i.organisation_id = ${viewer.organisationId} AND i.room_id = ${room.id} AND ${NEVER_ARRIVED}`)) as unknown as Array<{ id: string }>).map((r) => r.id));
  return rows
    .map(({ i, by }) => ({
      id: i.id,
      name: i.name,
      email: i.email,
      company: i.company,
      role: i.role,
      selfInvited: i.selfInvited,
      unverified: !!i.unverified,
      invitedBy: by,
      createdAt: i.createdAt,
      firstSeenAt: i.firstSeenAt,
      lastSeenAt: i.lastSeenAt,
      revokedAt: i.revokedAt,
      legacyToken: i.legacyToken,
      blocked: isBlocked(room, i.email),
      copyable: i.tokenSealed !== null,
      sentAt: i.sentAt,
      linkCopiedAt: i.linkCopiedAt,
      neverArrived: never.has(i.id),
    }))
    .sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt));
}

export type Joined = { ok: true; token: string; invitee: InviteeRow } | { ok: false; message: string };

/** The most people one room takes in through an open link: past it the link asks them to write to its owner, so a link passed around cannot fill the room's list without end. */
export const OPEN_LINK_PEOPLE = 500;

const NOT_OPEN = "This room is not open to that address. Ask the person who sent you here to invite you.";

/**
 * The one answer an open link gives whenever it does not let someone in: the address is already in the room (invited
 * by name, checked with a code, or given here before), was revoked, is at a blocked domain, the link has let in as
 * many as it takes, or it is being tried too often. One sentence for all of them, so the link tells nobody who is in
 * the room.
 */
export const OPEN_JOIN_REFUSED = "That address could not be let in here. If you were sent a link of your own, open that one. Otherwise give another address, or ask the person who sent you here.";

/**
 * Someone invites themselves by the room's link, and is given a link of their own. Two ways, and the caller says
 * which it checked:
 * - `checked` (the link for an allowed domain): the caller has verified the address with a code. The link is mailed
 *   to them so they keep it.
 * - `open` (0090, anyone with the link): the address is as they gave it. Nothing is mailed, since nobody showed the
 *   address is theirs, and **an address is never a way back in**: typing one that already has a row in the room,
 *   however that row was made, is refused, because whoever types it would otherwise become that person (their
 *   accepted terms, their approval, their questions). Someone coming back is known by what their browser holds
 *   (./returning.ts), or uses the link they were taken to; on another device they give another address or ask the
 *   room's owner, who copies their link from the People list. Every refusal is `OPEN_JOIN_REFUSED`. People let in by
 *   one link are counted per hour against the room's own number (0099, ./open-link-limit.ts; lib/outsiders/ratelimit.ts), and the count against
 *   `OPEN_LINK_PEOPLE` is taken with the room's row locked, so two joins at once cannot both take the last place.
 *   The join that takes the last place tells the room's owner, once.
 *
 * A room that is held, deleted, closed or not published lets nobody in either way.
 */
export async function joinRoom(tx: Tx, given: RoomRow, address: string, name: string | null, now = new Date(), how: "checked" | "open" = "checked"): Promise<Joined> {
  const refused: Joined = { ok: false, message: how === "open" ? OPEN_JOIN_REFUSED : NOT_OPEN };
  const email = normaliseAddress(address);
  // The room as it stands now, its row held: the caller read it before this transaction began.
  const [room] = (await tx.execute(sql`SELECT id FROM rooms WHERE id = ${given.id} FOR UPDATE`)).length ? await tx.select().from(rooms).where(eq(rooms.id, given.id)) : [];
  if (!email || !room || !roomIsOut(room) || room.deletedAt || (room.expiresAt && room.expiresAt <= now)) return refused;
  if (how === "open") {
    if (!room.openLink || isBlocked(room, email)) return refused;
  } else if (!room.selfInvite || !isAllowed(room, email)) return refused;
  const before = await tx.select({ id: invitees.id, revokedAt: invitees.revokedAt }).from(invitees).where(and(eq(invitees.roomId, room.id), eq(invitees.email, email)));
  if (how === "open" && before.length) return refused;
  if (before.some((b) => !b.revokedAt)) return { ok: false, message: "You are already invited to this room. Open the link in your invitation." };
  // A revoked address stays out: the join link must not undo its owner's revocation.
  if (before.length) return refused;
  let last = false;
  if (how === "open") {
    const [came] = await tx.select({ n: sql<number>`count(*)::int` }).from(invitees).where(and(eq(invitees.roomId, room.id), eq(invitees.unverified, true)));
    if ((came?.n ?? 0) >= OPEN_LINK_PEOPLE) return refused;
    // Only someone who is let in spends the link's hour (counted as a link's codes are, `outsider_attempts` taking
    // those kinds only, under a key no code is counted against): a try that is refused above, for an address already
    // in the room or a blocked domain, writes nothing, so trying those again and again shuts nobody else out. The
    // rooms' origin is told no client address on purpose (deploy/nginx-rooms.conf), so the count is the link's alone;
    // when it is reached the room's owner is told, once for the hour, since newcomers are then turned away.
    const key = `${room.id}:open-join`;
    const hourly = openJoinsOf(room);
    if (await overLimit(tx, "code-link", key, hourly, now)) {
      await notify(tx, [
        {
          organisationId: room.organisationId,
          userId: room.ownerId,
          kind: "room.link-busy",
          title: `${room.name}'s link has let in as many people as it takes in an hour`,
          body: `${hourly === 1 ? "1 person" : `${hourly} people`} came in by the room's link within an hour, which is as many as it is set to let in, so it is turning newcomers away until the hour has passed. To let in more, change "${OPEN_JOINS_WORDS.label}" under Who can open it, in the room's Share panel. If they are not people you expect, change who can open the room, or remove the ones who never came in from the People list.`,
          href: `/rooms/${room.id}?panel=share`,
          roomId: room.id,
          context: room.name,
          dedupeKey: `room.link-busy:${room.id}:${Math.floor(now.getTime() / 3_600_000)}`,
          at: now,
        },
      ]);
      return refused;
    }
    await recordAttempt(tx, "code-link", key, now);
    last = (came?.n ?? 0) + 1 === OPEN_LINK_PEOPLE;
  }
  const token = mint();
  const id = newId("inv");
  const mail = how === "checked" && !!mailConfig();
  const [row] = await tx
    .insert(invitees)
    .values({ id, organisationId: room.organisationId, roomId: room.id, tokenHash: tokenHash(token), tokenSealed: sealLink(token), name: clean(name, 120) ?? email.split("@")[0]!, email, selfInvited: true, unverified: how === "open" ? true : null, invitedBy: null, createdAt: now, sentAt: mail ? now : null })
    .returning();
  if (mail) await mailInvitation(tx, room, id, token);
  await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: room.organisationId, roomId: room.id, inviteeId: id, kind: "self-invited", at: now });
  if (last)
    await notify(tx, [
      {
        organisationId: room.organisationId,
        userId: room.ownerId,
        kind: "room.link-full",
        title: `${room.name}'s link has let in as many people as it takes`,
        body: `${OPEN_LINK_PEOPLE} people have come in by the room's link, so it lets nobody else in. Remove the ones who never came in from the People list, or invite people by name.`,
        href: `/rooms/${room.id}?panel=share`,
        roomId: room.id,
        context: room.name,
        at: now,
      },
    ]);
  return { ok: true, token, invitee: row! };
}

/**
 * Someone who came by an open link and never got past the join (`i` is the invitee): the room was never served to
 * them at their own link (`markArrived`), no visit of theirs is recorded, and they took no step and asked nothing.
 * A join made by a script that never follows where it is sent is all that is left. Someone who was served the
 * room's front page has opened the room, whether or not they then touched anything (the visit tracker counts
 * nothing until a real input), and is never one of these.
 */
const NEVER_ARRIVED = sql`i.unverified AND i.revoked_at IS NULL AND i.first_seen_at IS NULL AND i.last_seen_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.invitee_id = i.id)
         AND NOT EXISTS (SELECT 1 FROM room_questions q WHERE q.invitee_id = i.id)
         AND NOT EXISTS (SELECT 1 FROM gate_acceptances a WHERE a.invitee_id = i.id)
         AND NOT EXISTS (SELECT 1 FROM gate_approvals a WHERE a.invitee_id = i.id)
         AND NOT EXISTS (SELECT 1 FROM gate_verifications g WHERE g.invitee_id = i.id)
         AND NOT EXISTS (SELECT 1 FROM room_events e WHERE e.invitee_id = i.id AND e.kind <> 'self-invited')`;

/**
 * Records, once, that the room was served to someone at the link an open join gave them: they got past the join.
 * Only for an address nobody checked (0090): their own link is never mailed, so only a browser that sent the join
 * form and followed it gets here, never a mail scanner. It is no visit and counts as no open (the tracker decides
 * those); it only keeps them from being cleared away as someone who never came in.
 */
export async function markArrived(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, invitee: Pick<InviteeRow, "id" | "unverified">, now = new Date()): Promise<void> {
  if (!invitee.unverified) return;
  await db.execute(sql`
    INSERT INTO room_events (id, organisation_id, room_id, invitee_id, kind, at)
    SELECT ${newId("rev")}, ${room.organisationId}, ${room.id}, ${invitee.id}, 'arrived', ${now.toISOString()}::timestamptz
     WHERE NOT EXISTS (SELECT 1 FROM room_events e WHERE e.invitee_id = ${invitee.id} AND e.kind = 'arrived')`);
}

/**
 * Clears what a passed-around link left behind: everyone who came in by the room's open link and never got past the
 * join (`NEVER_ARRIVED`). Their rows go for good, since there is nothing of theirs to keep, and each place counts
 * against `OPEN_LINK_PEOPLE` no longer. For the room's managers; answers how many went.
 */
export async function removeUnopenedJoiners(db: Db, viewer: Viewer, roomId: string): Promise<number> {
  const { room } = await requireRoomManager(db, viewer, roomId, { closing: true });
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${room.id} FOR UPDATE`);
    const gone = (await tx.execute(sql`
      DELETE FROM invitees i
       WHERE i.organisation_id = ${room.organisationId} AND i.room_id = ${room.id} AND ${NEVER_ARRIVED}
      RETURNING i.id`)) as unknown as Array<{ id: string }>;
    if (gone.length) await recordRoom(tx, viewer, "room.unopened_removed", room.id, { removed: gone.length });
    return gone.length;
  });
}

/**
 * Pasted people, added at once (rooms redesign §6): the paste read again here (`planInvites`), every new address
 * given a link of its own in one transaction, sealed so it can be copied or sent later, and nothing sent. A Fennec
 * deal's person keeps their contact. Answers who was added, and the plan, for what was not.
 */
export async function inviteMany(db: Db, viewer: Viewer, roomId: string, raw: string, contacts: Readonly<Record<string, string>> = {}): Promise<{ added: Array<{ id: string; name: string; email: string }>; plan: InvitePlan }> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  requireOut(room);
  const live = await db.select({ email: invitees.email }).from(invitees).where(and(eq(invitees.roomId, room.id), isNull(invitees.revokedAt)));
  const plan = planInvites(raw, room, live.map((l) => l.email));
  const rows = addable(plan);
  if (!rows.length) throw new RoomRefusal(plan.rows.length ? "Nobody new to add: everyone pasted is already invited, at a blocked domain, or listed twice." : "Paste at least one email address.");
  const added: Array<{ id: string; name: string; email: string }> = [];
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${room.id} FOR UPDATE`);
    for (const r of rows) {
      const token = mint();
      const id = newId("inv");
      await tx.insert(invitees).values({ id, organisationId: room.organisationId, roomId: room.id, tokenHash: tokenHash(token), tokenSealed: sealLink(token), name: r.name, email: r.email, fennecContactId: clean(contacts[r.email], 120), invitedBy: viewer.id });
      await recordRoom(tx, viewer, "room.invited", room.id, { inviteeId: id, email: r.email, sent: false, many: true });
      added.push({ id, name: r.name, email: r.email });
    }
  });
  return { added, plan };
}

/**
 * Sends people their invitations (rooms redesign §6): one `room-invite` each, their own link opened from its seal
 * for the queue's sealed copy, `sent_at` set, and the sender told in the bell that they are on their way. A link
 * made before links were kept (the old data room's, Apex's two) has nothing to send: it is skipped and named, and
 * a new link is the owner's choice, never made here. Answers who was sent and who was skipped.
 */
export async function sendInvitations(db: Db, viewer: Viewer, roomId: string, inviteeIds: readonly string[], now = new Date()): Promise<{ sent: string[]; skipped: string[] }> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  requireOut(room);
  if (!mailConfig()) throw new RoomRefusal("This Vulpes is not set up to send email. Copy the links and send each person theirs.");
  if (room.expiresAt && room.expiresAt <= now) throw new RoomRefusal("The room has closed. Publish it again before sending anything.");
  if (!inviteeIds.length) throw new RoomRefusal("Choose who to send it to.");
  const rows = await db.select().from(invitees).where(and(eq(invitees.roomId, room.id), isNull(invitees.revokedAt), inArray(invitees.id, [...inviteeIds])));
  const sent: string[] = [];
  const skipped: string[] = [];
  await db.transaction(async (tx) => {
    for (const r of rows) {
      let token: string | null = null;
      try {
        token = r.tokenSealed ? roomLinkBox.decryptSecret(r.tokenSealed) : null;
      } catch {
        token = null;
      }
      if (!token || tokenHash(token) !== r.tokenHash || isBlocked(room, r.email)) {
        skipped.push(r.name);
        continue;
      }
      await mailInvitation(tx, room, r.id, token, now);
      await tx.update(invitees).set({ sentAt: now }).where(eq(invitees.id, r.id));
      await recordRoom(tx, viewer, "room.invitation_sent", room.id, { inviteeId: r.id });
      sent.push(r.name);
    }
    if (sent.length)
      await notify(tx, [
        {
          organisationId: room.organisationId,
          userId: viewer.id,
          kind: "room.invitations-sent",
          title: sent.length === 1 ? `${sent[0]}'s invitation to ${room.name} is on its way` : `Invitations to ${room.name} are on their way to ${sent.length} people`,
          body: sent.join(", "),
          href: `/rooms/${room.id}#people`,
          roomId: room.id,
          context: room.name,
          at: now,
        },
      ]);
  });
  return { sent, skipped };
}
