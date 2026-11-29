/**
 * Adding a reference to a room (design §11.1): a document another product keeps, shown in
 * the room without being copied. Only the room's owner and its space's managers add one, and only with their own
 * eyes on the source: the picker is their own `find` (lib/suite/client.ts) and the add asks their own `may_see`
 * again, so a reference is never something the person adding it could not open themselves.
 *
 * - **Corsac** offers its completed documents; **Fennec** its documents, only where it keeps its own (Fennec's find
 *   answers none otherwise).
 * - **Pinned, never "the latest".** A reference holds one version: Fennec's version id and its SHA-256, or a Corsac
 *   document's latest sealed revision's SHA-256, and the title it had then, as the source's own find answers it
 *   (`pinFromSource`). A document the source answers no pin for is not added. Showing another version is a new
 *   reference (lib/rooms/publish.ts refuses to republish one).
 * - **Ready** means the product's door is set (Fennec's pair, or `LIBRARY_CORSAC_SECRET` for Corsac) and its suite
 *   links are live for the organisation (Admin connected, its origin known, its switch on): the picker needs the
 *   second, every view the first. A room needs neither: without them it shows its own pages exactly as before.
 */
import { isRecordId } from "@codefox/shared/contracts/suite-graph.ts";
import { eq, max } from "drizzle-orm";
import { corsacDoor, fennecPeer } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { roomItems, roomPublications, type ReferenceApp, type ReferenceType } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { slugFor } from "@/lib/rooms/aliases";
import { lockRoom, uniqueSlug } from "@/lib/rooms/items";
import { presetOf, recordRoom, requireLive, requireRoomManager, RoomRefusal } from "@/lib/rooms/rooms";
import { find as suiteFind, maySee as suiteMaySee, type VisibleRecord } from "@/lib/suite/client";
import { recordKey } from "@/lib/suite/refs";
import { suiteProducts } from "@/lib/suite/settings";
import type { Viewer } from "@/lib/spaces/access";

export const REFERENCE_APPS: readonly ReferenceApp[] = ["fennec", "corsac"];

const NAMES: Record<ReferenceApp, string> = { fennec: "Fennec", corsac: "Corsac" };
const TYPES: Record<ReferenceApp, ReferenceType> = { fennec: "document-version", corsac: "signed-document" };

export interface ReferenceSource {
  app: ReferenceApp;
  name: string;
  /** Documents may be added from it now. */
  ready: boolean;
  /** Why not, for the owner, when it is not. */
  why: string | null;
}

/** Which products this organisation's rooms may add documents from now, and why not where they may not. */
export async function referenceSources(db: DbOrTx, organisationId: string): Promise<ReferenceSource[]> {
  const products = await suiteProducts(db, organisationId);
  const paired: Record<ReferenceApp, boolean> = { fennec: fennecPeer() !== null, corsac: corsacDoor() !== null };
  return REFERENCE_APPS.map((app) => {
    const name = NAMES[app];
    const live = products.find((p) => p.app === app)?.live ?? false;
    const why = !paired[app]
      ? `This Vulpes is not paired with ${name} for documents.`
      : !live
        ? `${name}'s links are off for this organisation, or Foxden Admin is not connected. A manager switches them on in Settings.`
        : null;
    return { app, name, ready: why === null, why };
  });
}

/** What pins a reference: the version the source holds now, and its SHA-256. */
export interface Pin {
  /** Fennec's version id; null for Corsac. */
  versionId: string | null;
  sha256: string;
}

/** Reads the pin of a document the person adding it may see. Null: the source did not say. */
export type PinSource = (viewer: Viewer, record: VisibleRecord) => Promise<Pin | null>;

/**
 * The pin the source answers for this document in the person's own find (`pin` on a find record of the suite graph),
 * asked by the document's id, which Fennec's and Corsac's find match exactly, so a crowd of documents with the same
 * title cannot hide it. Fennec answers its latest version that may go outside; Corsac its latest sealed revision once
 * its timestamp revision is in. Null when the source answers none; a source that does not answer is refused.
 */
export async function pinFromSource(viewer: Viewer, record: VisibleRecord, find: typeof suiteFind = suiteFind): Promise<Pin | null> {
  const app = record.app as ReferenceApp;
  const found = await find(viewer, app, record.id, ["document"]);
  if (found.unanswered) throw new RoomRefusal(`${NAMES[app]} did not answer just now. Try again in a minute.`);
  const pin = found.records.find((r) => r.app === app && r.type === "document" && r.id === record.id)?.pin;
  return pin ? { versionId: pin.version ?? null, sha256: pin.sha256 } : null;
}

/** Why a source answered no pin, in the words the person adding it sees. */
const UNPINNED: Record<ReferenceApp, string> = {
  fennec: "Fennec does not let this document go outside (it is internal, confidential or retired, or Fennec keeps its client documents elsewhere), so a room cannot show it.",
  corsac: "Corsac is still sealing this document, so it cannot go in a room yet. Try again in a few minutes.",
};

export interface ReferenceDeps {
  find?: typeof suiteFind;
  maySee?: typeof suiteMaySee;
  pin?: PinSource;
}

/** A document the picker offers. */
export interface Offer {
  id: string;
  title: string;
  detail: string | null;
}

/** Only what may be a reference: Corsac's completed documents; Fennec's documents (which it offers only where it keeps its own). */
const offerable = (app: ReferenceApp, r: VisibleRecord) => r.app === app && r.type === "document" && isRecordId(app, "document", r.id) && (app !== "corsac" || r.state === "completed");

async function requireSource(db: DbOrTx, organisationId: string, app: ReferenceApp): Promise<void> {
  if (!REFERENCE_APPS.includes(app)) throw new RoomRefusal("Documents come from Fennec or Corsac.");
  const source = (await referenceSources(db, organisationId)).find((s) => s.app === app)!;
  if (!source.ready) throw new RoomRefusal(source.why!);
}

/** The picker: documents in that product matching `q` that the person may see there, asked as them. */
export async function findDocuments(db: DbOrTx, viewer: Viewer, roomId: string, app: ReferenceApp, q: string, deps: ReferenceDeps = {}): Promise<{ offers: Offer[]; unanswered: boolean }> {
  await requireRoomManager(db, viewer, roomId);
  await requireSource(db, viewer.organisationId, app);
  const query = q.replace(/\s+/g, " ").trim();
  if (!query) return { offers: [], unanswered: false };
  const found = await (deps.find ?? suiteFind)(viewer, app, query.slice(0, 200), ["document"]);
  return { offers: found.records.filter((r) => offerable(app, r)).map((r) => ({ id: r.id, title: r.title, detail: r.detail })), unanswered: found.unanswered };
}

export interface NewReference {
  app: ReferenceApp;
  documentId: string;
  title?: string | null;
  summary?: string | null;
  gated?: boolean;
}

/** The words for a document the person adding it cannot see (or that is not a finished one), whichever it was. */
const NOT_YOURS = (name: string) => `That document is not one you can see in ${name}, or it is not one a room can show.`;

/**
 * Adds a reference, pinned, and publishes it. The source is asked as the person adding it whether they may see it
 * (a refusal, a timeout or an unreadable answer is a no), then what to pin. Its controls start from the room's preset.
 */
export async function addReference(db: Db, viewer: Viewer, roomId: string, input: NewReference, deps: ReferenceDeps = {}): Promise<string> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  // A held room (0068) publishes nothing, and a reference is published as it goes in: it waits for the room.
  requireLive(room);
  await requireSource(db, viewer.organisationId, input.app);
  const name = NAMES[input.app];
  if (!isRecordId(input.app, "document", input.documentId)) throw new RoomRefusal(NOT_YOURS(name));
  const ref = { app: input.app, type: "document", id: input.documentId };
  const sight = await (deps.maySee ?? suiteMaySee)(viewer, [ref]);
  if (sight.unanswered.includes(input.app)) throw new RoomRefusal(`${name} did not answer just now. Try again in a minute.`);
  const record = sight.visible.get(recordKey(ref));
  if (!record || !offerable(input.app, record)) throw new RoomRefusal(NOT_YOURS(name));
  const pin = await (deps.pin ?? ((v: Viewer, r: VisibleRecord) => pinFromSource(v, r, deps.find)))(viewer, record);
  if (!pin) throw new RoomRefusal(UNPINNED[input.app]);
  if (!/^[a-f0-9]{64}$/.test(pin.sha256) || (input.app === "fennec") !== !!pin.versionId)
    throw new RoomRefusal(`${name} did not say which version of this document to pin, so it cannot go in a room yet.`);
  const pinnedTitle = record.title.replace(/\s+/g, " ").trim().slice(0, 300);
  const title = (input.title?.replace(/\s+/g, " ").trim() || pinnedTitle).slice(0, 200);
  const summary = input.summary?.trim() || null;
  if (summary && summary.length > 600) throw new RoomRefusal("A summary is at most 600 characters.");
  const preset = await presetOf(db, viewer.organisationId, room.preset);
  const id = newId("rit");
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const [last] = await tx.select({ n: max(roomItems.position) }).from(roomItems).where(eq(roomItems.roomId, room.id));
    await tx.insert(roomItems).values({
      id,
      organisationId: room.organisationId,
      roomId: room.id,
      position: (last?.n ?? 0) + 1,
      pageId: null,
      refApp: input.app,
      refType: TYPES[input.app],
      refId: input.documentId,
      refVersionId: pin.versionId,
      refSha256: pin.sha256,
      refTitle: pinnedTitle,
      gated: input.gated ?? false,
      slug: await uniqueSlug(tx, room.id, slugFor(title)),
      title,
      summary,
      downloads: preset.downloads,
      watermark: preset.watermark,
      print: preset.print,
      addedBy: viewer.id,
    });
    await tx.insert(roomPublications).values({ id: newId("rpb"), organisationId: room.organisationId, roomId: room.id, itemId: id, action: "added", publishedBy: viewer.id });
    await recordRoom(tx, viewer, "room.reference_added", room.id, { itemId: id, app: input.app, documentId: input.documentId, versionId: pin.versionId, sha256: pin.sha256 });
  });
  return id;
}
