/**
 * An artifact in a room (design §10, §11): drawn in the same sandboxed frame a share's
 * is, on the rooms' origin (`/r/_f/`, `/r/_m/`), for the `room` audience, whose subject is the invitee.
 * Its large media (video, big images) stream from the rooms' origin by hash, never inlined (founder),
 * through WS3's media route, which asks `roomMayRead` at every range request.
 *
 * The frame and media routes read no cookie, so the audience is decided again at every use: the invitee's
 * link still live, the room open, their domain not blocked, and the version the token opens still what one
 * of the room's live items serves them now (lib/rooms/deliver.ts, gate included). A version published over,
 * an item removed or withdrawn, a gate that shuts: the next request is a 404.
 */
import { artifactOrigins, artifactSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import type { FrameMode } from "@/lib/db/schema";
import { frameSrc } from "@/lib/artifacts/csp";
import { mintFrameToken, type FrameGrant } from "@/lib/artifacts/frame-token";
import { artifactVersion } from "@/lib/artifacts/read";
import type { Viewer } from "@/lib/spaces/access";
import { itemById, itemView, liveItems, type Reader, type RoomItemRow } from "./deliver";
import { requireRoomManager, sourceSpaceIds, type RoomRow } from "./rooms";
import { livePreviewVisitor, PREVIEW_VISITOR } from "./links";
import { liveInvitee } from "./visitor";

export type RoomFrame = { src: string; token: string; mode: FrameMode } | { error: string };

const NOT_HERE = { error: "There is no interactive page there that you can open." };

/** A frame for the artifact this item serves this invitee; the caller has checked their visit. */
export async function roomFrame(db: DbOrTx, room: RoomRow, reader: Reader, item: RoomItemRow): Promise<RoomFrame> {
  const view = await itemView(db, room, reader, item);
  if (view.state !== "open" || view.page.kind !== "artifact") return NOT_HERE;
  const v = await artifactVersion(db, { organisationId: room.organisationId, pageId: view.page.id }, { id: view.version.id });
  if (!v) return NOT_HERE;
  const mode: FrameMode = v.sandboxFlag ? "static" : "scripts";
  const { token } = await mintFrameToken(
    db,
    { organisationId: room.organisationId, pageId: view.page.id, versionId: v.id, audience: { kind: "room", subjectId: reader.id }, base: "rooms", mode },
    artifactSettings().frameTtlMs,
  );
  return { src: frameSrc(artifactOrigins(), "rooms", token), token, mode };
}

/**
 * A frame for the room's editor: an interactive page of the room, drawn on the
 * room's own page as someone who has just arrived is served it, for a person who manages the room and nobody else.
 * What it shows is decided as a newcomer's view is (`itemView` for a reader with nobody's row: the version the room
 * serves, the newest that may leave where it keeps up, and nothing of an item that is shut), so the editor never
 * frames more than the room would send. The token is the manager's own (the `member` audience, on the app's origin,
 * in the same sandbox as every frame), so each request still asks whether they may read the page: a manager who
 * cannot open the page itself gets no frame. Someone who does not manage the room is refused before anything is read.
 */
export async function editorFrame(db: DbOrTx, viewer: Viewer, roomId: string, itemId: string): Promise<RoomFrame> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const item = await itemById(db, room, itemId);
  if (!item) return NOT_HERE;
  const view = await itemView(db, room, { id: `${PREVIEW_VISITOR}editor`, email: "" }, item);
  if (view.state !== "open" || view.page.kind !== "artifact") return NOT_HERE;
  const v = await artifactVersion(db, { organisationId: room.organisationId, pageId: view.page.id }, { id: view.version.id });
  if (!v) return NOT_HERE;
  const mode: FrameMode = v.sandboxFlag ? "static" : "scripts";
  const { token } = await mintFrameToken(db, { organisationId: room.organisationId, pageId: view.page.id, versionId: v.id, audience: { kind: "member", userId: viewer.id }, base: "app", mode }, artifactSettings().frameTtlMs);
  return { src: frameSrc(artifactOrigins(), "app", token), token, mode };
}

/** The `room` audience (lib/artifacts/frame-token.ts's `AUDIENCES`): may this grant's invitee still see what it opens? */
export async function roomMayRead(db: DbOrTx, grant: FrameGrant): Promise<boolean> {
  if (grant.audience.kind !== "room" || grant.base !== "rooms" || !grant.versionId || grant.draftHtml) return false;
  // A visitor's preview stands its reader in for an invitee; it reads while the preview lasts (lib/rooms/links.ts).
  const subject = grant.audience.subjectId;
  const live = subject.startsWith(PREVIEW_VISITOR) ? await livePreviewVisitor(db, grant.organisationId, subject) : await liveInvitee(db, grant.organisationId, subject);
  if (!live) return false;
  const { room, invitee } = live;
  const sources = await sourceSpaceIds(db, room);
  for (const item of await liveItems(db, room)) {
    if (item.pageId !== grant.pageId && item.lockedPageId !== grant.pageId) continue;
    const view = await itemView(db, room, { id: invitee.id, email: invitee.email }, item, sources);
    if (view.state === "open" && view.page.id === grant.pageId && view.version.id === grant.versionId) return true;
  }
  return false;
}
