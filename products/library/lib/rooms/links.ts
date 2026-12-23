/**
 * A room's links kept so a manager can copy them again, and previews (0044; the rooms redesign §5).
 *
 * - **Sealed, never shown by default.** Every link made from 0044 on keeps its token in a secretbox under the
 *   app's secret (`roomLinkBox`, salt `library-room-links`), the way a mirror's credential is kept
 *   (lib/mirror/config.ts). Lookups stay by the token's SHA-256, so the link grammar is untouched. The sealed
 *   token never appears in a page, an export (lib/export/records.ts drops it), an MCP answer or a log; only
 *   `copyLink` opens it, for the room's managers, and that is audited.
 * - **What it costs.** A copy of the database together with `APP_SECRET` now yields working links; the secret
 *   already opens queued mail and a mirror's keys. Rotating the secret ends copying again (the links keep
 *   working, and their rows offer a new one). A link made before 0044, Apex's two included, has nothing sealed:
 *   its row says so and offers a new link, which is never made by itself.
 * - **A preview** (`previewLink`) is a 43-character link to the room as one invitee sees it, for 30 minutes,
 *   that records nothing: no visit, question, download, gate action, alert or word to Fennec or Corsac. Its
 *   token's digest is all that is kept (`room_previews`). `previewRoomLink` (0046) is the same for the room as
 *   a visitor who has just arrived sees it, with nobody in the room needed.
 */
import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull, like, lt } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { invitees, roomPreviews, rooms } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import { tokenHash } from "./aliases";
import { roomLinkBox } from "./link-box";
import type { InviteeRow } from "./invitees";
import { recordRoom, requireRoomManager, roomLink, RoomRefusal, type RoomRow } from "./rooms";

export { roomLinkBox } from "./link-box";

/** How long a preview lasts: long enough to look, short enough that a forwarded one is soon nothing. */
export const PREVIEW_MINUTES = 30;

/**
 * How long an ended preview is kept, so its link says the preview has ended (rather than that it is not a link at
 * all) when its manager comes back to the tab (Bastian). It opens nothing in that time.
 */
const ENDED_KEPT_MS = 86_400_000;

export type CopiedLink =
  | { ok: true; link: string }
  /** `made-before`: a link from before 0044, never sealed. `secret-changed`: sealed under an app secret since rotated. Either way: make a new one. */
  | { ok: false; why: "made-before" | "secret-changed"; message: string };

const MADE_BEFORE = "This link was made before links were saved, so it can't be shown again. Make a new link; the old one stops.";
const SECRET_CHANGED = "This link can no longer be copied here (this server's secret has changed since it was made). It still works; make a new link to copy one.";

function opened(sealed: string | null): { ok: true; token: string } | { ok: false; why: "made-before" | "secret-changed" } {
  if (!sealed) return { ok: false, why: "made-before" };
  try {
    return { ok: true, token: roomLinkBox.decryptSecret(sealed) };
  } catch {
    return { ok: false, why: "secret-changed" };
  }
}

/** An invitee's own link again, for the room's managers only, audited. Copying it does not change it. */
export async function copyLink(db: Db, viewer: Viewer, inviteeId: string, now = new Date()): Promise<CopiedLink> {
  const [invitee] = await db.select().from(invitees).where(and(eq(invitees.id, inviteeId), eq(invitees.organisationId, viewer.organisationId)));
  if (!invitee) throw new RoomRefusal("That invitation does not exist.");
  const { room } = await requireRoomManager(db, viewer, invitee.roomId);
  if (invitee.revokedAt) throw new RoomRefusal("That invitation was revoked. Invite them again.");
  const got = opened(invitee.tokenSealed);
  // The token is checked against the one the link answers to: a sealed copy that drifted is not handed out.
  if (got.ok && tokenHash(got.token) !== invitee.tokenHash) return { ok: false, why: "secret-changed", message: SECRET_CHANGED };
  await db.transaction(async (tx) => {
    if (got.ok) await tx.update(invitees).set({ linkCopiedAt: now }).where(eq(invitees.id, invitee.id));
    await recordRoom(tx, viewer, "room.link_copied", room.id, { inviteeId: invitee.id, copied: got.ok, ...(got.ok ? {} : { why: got.why }) });
  });
  if (!got.ok) return { ok: false, why: got.why, message: got.why === "made-before" ? MADE_BEFORE : SECRET_CHANGED };
  return { ok: true, link: roomLink(got.token) };
}

/**
 * A preview of the room as this invitee sees it, for 30 minutes: their gate as it stands for them, their
 * name on the pages, and nothing recorded (lib/rooms/visitor.ts marks the visit `preview`). For the room's
 * managers only, audited. Expired previews of the organisation go as a new one is made.
 */
export async function previewLink(db: Db, viewer: Viewer, inviteeId: string, now = new Date()): Promise<{ link: string; expiresAt: Date }> {
  const [invitee] = await db.select().from(invitees).where(and(eq(invitees.id, inviteeId), eq(invitees.organisationId, viewer.organisationId)));
  if (!invitee) throw new RoomRefusal("That invitation does not exist.");
  const { room } = await requireRoomManager(db, viewer, invitee.roomId);
  if (invitee.revokedAt) throw new RoomRefusal("That invitation was revoked, so there is nothing of theirs to preview.");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PREVIEW_MINUTES * 60_000);
  await db.transaction(async (tx) => {
    await tx.delete(roomPreviews).where(and(eq(roomPreviews.organisationId, viewer.organisationId), lt(roomPreviews.expiresAt, new Date(now.getTime() - ENDED_KEPT_MS))));
    await tx.insert(roomPreviews).values({ tokenHash: tokenHash(token), organisationId: room.organisationId, roomId: room.id, inviteeId: invitee.id, viewerId: viewer.id, createdAt: now, expiresAt });
    await recordRoom(tx, viewer, "room.previewed", room.id, { inviteeId: invitee.id, expiresAt });
  });
  return { link: roomLink(token), expiresAt };
}

/**
 * A preview of the room as a visitor who has just arrived sees it (0046; the room head's Preview): every step
 * still to take, so each locked item stays shut, and nothing recorded, exactly as a person's preview. It needs
 * nobody in the room. For its managers only, audited, for 30 minutes.
 */
export async function previewRoomLink(db: Db, viewer: Viewer, roomId: string, now = new Date()): Promise<{ link: string; expiresAt: Date }> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PREVIEW_MINUTES * 60_000);
  await db.transaction(async (tx) => {
    await tx.delete(roomPreviews).where(and(eq(roomPreviews.organisationId, viewer.organisationId), lt(roomPreviews.expiresAt, new Date(now.getTime() - ENDED_KEPT_MS))));
    await tx.insert(roomPreviews).values({ tokenHash: tokenHash(token), organisationId: room.organisationId, roomId: room.id, inviteeId: null, viewerId: viewer.id, createdAt: now, expiresAt });
    await recordRoom(tx, viewer, "room.previewed", room.id, { inviteeId: null, expiresAt });
  });
  return { link: roomLink(token), expiresAt };
}

/**
 * Who a visitor's preview shows the room to: nobody's row, standing in for one only on the page (never written:
 * a preview records nothing, so no row ever carries this id). No name, so a welcome note keeps its
 * `{first name}` as written and the owner sees where each reader's goes.
 */
/** What a visitor's preview (0046) stands its reader in as: never an invitee's id, so nothing mistakes one for the other. */
export const PREVIEW_VISITOR = "visitor-";

function arrivingVisitor(room: RoomRow, digest: string, now: Date): InviteeRow {
  return {
    id: `${PREVIEW_VISITOR}${digest.slice(0, 16)}`,
    organisationId: room.organisationId,
    roomId: room.id,
    tokenHash: digest,
    tokenSealed: null,
    legacyToken: false,
    name: "",
    email: "",
    company: null,
    role: null,
    fennecContactId: null,
    selfInvited: false,
    unverified: null,
    invitedBy: null,
    createdAt: now,
    firstSeenAt: null,
    lastSeenAt: null,
    alertedAt: null,
    revokedAt: null,
    revokedBy: null,
    sentAt: null,
    linkCopiedAt: null,
  };
}

/**
 * The live visitor's preview a frame's reader stands for (`PREVIEW_VISITOR` and the first 16 hex of its token's digest),
 * as `liveInvitee` answers an invitee: not expired, its room not deleted or closed. An interactive page in a preview is
 * drawn in a frame whose every request asks again (lib/rooms/frames.ts `roomMayRead`), and a preview's reader is no
 * invitee, so without this its frame answered 404: the page a person previews before publishing a room never showed.
 * A preview of a held room answers too: it is its manager's own look at what publishing would send.
 */
export async function livePreviewVisitor(db: DbOrTx, organisationId: string, readerId: string, now = new Date()): Promise<{ invitee: InviteeRow; room: RoomRow } | null> {
  const prefix = readerId.slice(PREVIEW_VISITOR.length);
  if (!readerId.startsWith(PREVIEW_VISITOR) || !/^[0-9a-f]{16}$/.test(prefix)) return null;
  const rows = await db
    .select({ preview: roomPreviews, room: rooms })
    .from(roomPreviews)
    .innerJoin(rooms, and(eq(rooms.organisationId, roomPreviews.organisationId), eq(rooms.id, roomPreviews.roomId)))
    .where(and(eq(roomPreviews.organisationId, organisationId), isNull(roomPreviews.inviteeId), gt(roomPreviews.expiresAt, now), isNull(rooms.deletedAt), like(roomPreviews.tokenHash, `${prefix}%`)));
  const row = rows.length === 1 ? rows[0]! : null;
  if (!row || (row.room.expiresAt && row.room.expiresAt <= now)) return null;
  return { invitee: arrivingVisitor(row.room, row.preview.tokenHash, now), room: row.room };
}

/**
 * A preview by its link, live (not expired, its room not deleted, and a person's preview's person not revoked),
 * or null. `as` names whose view it shows; null for a visitor's (0046), whose invitee only stands in.
 */
/** Whether a token is a preview that has ended (kept a day after: `ENDED_KEPT_MS`), of a room not deleted. */
export async function previewEnded(db: DbOrTx, token: string, now = new Date()): Promise<boolean> {
  const [row] = await db
    .select({ at: roomPreviews.expiresAt })
    .from(roomPreviews)
    .innerJoin(rooms, and(eq(rooms.organisationId, roomPreviews.organisationId), eq(rooms.id, roomPreviews.roomId)))
    .where(and(eq(roomPreviews.tokenHash, tokenHash(token)), isNull(rooms.deletedAt)));
  return !!row && row.at <= now;
}

export async function previewByToken(db: DbOrTx, token: string, now = new Date()): Promise<{ preview: typeof roomPreviews.$inferSelect; invitee: InviteeRow; room: RoomRow; as: string | null } | null> {
  const digest = tokenHash(token);
  const [row] = await db
    .select({ preview: roomPreviews, invitee: invitees, room: rooms })
    .from(roomPreviews)
    .leftJoin(invitees, and(eq(invitees.organisationId, roomPreviews.organisationId), eq(invitees.id, roomPreviews.inviteeId)))
    .innerJoin(rooms, and(eq(rooms.organisationId, roomPreviews.organisationId), eq(rooms.id, roomPreviews.roomId)))
    .where(and(eq(roomPreviews.tokenHash, digest), isNull(rooms.deletedAt)));
  if (!row || row.preview.expiresAt <= now) return null;
  if (row.preview.inviteeId === null) return { preview: row.preview, invitee: arrivingVisitor(row.room, digest, now), room: row.room, as: null };
  if (!row.invitee || row.invitee.revokedAt || row.invitee.roomId !== row.room.id) return null;
  return { preview: row.preview, invitee: row.invitee, room: row.room, as: row.invitee.name };
}
