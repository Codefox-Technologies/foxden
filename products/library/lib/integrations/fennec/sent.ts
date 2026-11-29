/**
 * A version published to a room linked to a Fennec deal, as Fennec records it:
 * while Fennec keeps its own client documents, the version goes onto the deal (`addDocumentVersion`) and is
 * marked sent on the `data_room` channel to each of the room's invitees (`markDocumentSent`); while Fennec
 * keeps them in Library, Library already has it and Fennec writes nothing. That is Fennec's to decide, so
 * Library always tells it.
 *
 * One `library.deliver.fennec.document-sent` job per room and version, in the transaction of the publication
 * (an item added, a new version published), so it runs once; Fennec takes the event's id once too, and an
 * unchanged content is the same version there. What it carries is what the delivery boundary would serve
 * an invitee of the open cut, built when the lane sends it: a doc's text inline, a file's bytes as a
 * reference Fennec fetches back from Library (`/api/suite/fennec/files/<versionId>`, signed with the pair's
 * secret, checked by hash). A version the boundary will not serve (withdrawn, flagged, internal) is not sent.
 */
import { buildLibraryEvent, LIBRARY_SENT_TEXT_MAX, type LibraryDocumentSent } from "@codefox/shared/contracts/library-fennec.ts";
import { and, asc, eq, isNull } from "drizzle-orm";
import { env, fennecPeer } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomItems, rooms, users } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { cutDelivery } from "@/lib/rooms/deliver";
import { roomIsOut, sourceSpaceIds, type RoomRow } from "@/lib/rooms/rooms";
import { isPreview } from "@/lib/rooms/visits/alerts";
import { roomRef } from "./visits";

/** On Library's origin: a published version's file, to Fennec alone. */
export const fennecFilePath = (versionId: string) => `/api/suite/fennec/files/${encodeURIComponent(versionId)}`;

/** Queued in the publication's transaction, for a room linked to a deal while the pair is set. */
export async function queueFennecSent(tx: DbOrTx, at: { room: Pick<RoomRow, "id" | "organisationId" | "fennecDealId">; itemId: string; versionId: string; /** Who published it; null for an item a view brought in by keeping up (lib/rooms/keeps-up.ts), which nobody published by hand. */ by: string | null }): Promise<void> {
  if (!fennecPeer() || !at.room.fennecDealId) return;
  await enqueueDelivery(
    tx,
    "library.deliver.fennec.document-sent",
    { organisationId: at.room.organisationId, roomId: at.room.id, itemId: at.itemId, versionId: at.versionId, by: at.by, at: new Date().toISOString() },
    { idempotencyKey: `fennec-sent:${at.room.id}:${at.versionId}` },
  );
}

const extension = (contentType: string) => ({ "application/pdf": ".pdf", "text/html": ".html", "image/png": ".png", "image/jpeg": ".jpg" })[contentType] ?? "";

/** The publication as `library.document.sent`; null when the room, its deal or the version can no longer be sent. */
export async function sentEvent(
  db: DbOrTx,
  payload: { organisationId: string; roomId: string; itemId: string; versionId: string; by: string | null; at: string },
  opts: { id: string; now?: Date },
): Promise<LibraryDocumentSent | null> {
  const [row] = await db
    .select({ room: rooms, item: roomItems })
    .from(roomItems)
    .innerJoin(rooms, and(eq(rooms.organisationId, roomItems.organisationId), eq(rooms.id, roomItems.roomId)))
    .where(and(eq(roomItems.organisationId, payload.organisationId), eq(roomItems.id, payload.itemId), eq(rooms.id, payload.roomId)));
  // A room that is not out (held, or a draft nobody has published) has sent nothing to anyone.
  if (!row || !row.room.fennecDealId || row.room.deletedAt || !roomIsOut(row.room)) return null;
  const { room, item } = row;
  const cut = await cutDelivery(db, room, await sourceSpaceIds(db, room), item.pageId, payload.versionId);
  if (!cut.ok) return null;
  const { page, version } = cut;
  const base = (version.fileName ?? page.title).replace(/[\\/]+/g, " ").trim().slice(0, 200) || "document";
  let content: LibraryDocumentSent["version"]["content"];
  let fileName: string;
  if (version.markdown !== null) {
    if (version.markdown.length > LIBRARY_SENT_TEXT_MAX || !version.markdown.trim()) return null;
    content = { text: version.markdown };
    fileName = /\.md$/i.test(base) ? base : `${base}.md`;
  } else if (version.blob) {
    fileName = version.fileName ?? `${base}${extension(version.blob.contentType)}`;
    content = {
      file: {
        orgId: room.organisationId,
        app: "library",
        objectId: version.id,
        filename: fileName.slice(0, 300),
        contentType: version.blob.contentType,
        bytes: version.blob.size,
        sha256: version.blob.hash,
        href: `${env().BASE_URL.replace(/\/+$/, "")}${fennecFilePath(version.id)}`,
      },
    };
  } else return null;
  const people = await db
    .select({ name: invitees.name, email: invitees.email, role: invitees.role, fennecContactId: invitees.fennecContactId })
    .from(invitees)
    .where(and(eq(invitees.organisationId, room.organisationId), eq(invitees.roomId, room.id), isNull(invitees.revokedAt)))
    .orderBy(asc(invitees.createdAt));
  // Nobody published an item that arrived by keeping up: the record names no publisher rather than whoever added its space.
  const [by] = payload.by ? await db.select({ name: users.name, email: users.email }).from(users).where(and(eq(users.organisationId, room.organisationId), eq(users.id, payload.by))) : [];
  return buildLibraryEvent({
    type: "library.document.sent",
    orgId: room.organisationId,
    id: opts.id,
    emittedAt: opts.now ?? new Date(),
    room: roomRef(room),
    item: { id: item.id, title: item.title.slice(0, 300) },
    page: { id: page.id, title: page.title.slice(0, 300) || "Untitled", url: new URL(`/p/${page.id}`, env().BASE_URL).toString() },
    version: { id: version.id, number: version.number, publishedAt: payload.at, fileName: fileName.slice(0, 300), content },
    recipients: people.filter((p) => !isPreview(p)).slice(0, 200).map((p) => ({ name: p.name, email: p.email, fennecContactId: p.fennecContactId })),
    publishedBy: by ? { name: by.name, email: by.email } : null,
  });
}
