/**
 * A part a beat names that the served cut does not have is dropped. A gated item shown as its title and
 * summary alone has one part, `locked`. A reference's PDF has no pages until this process has fetched it.
 * Versions are immutable, so what is read from one is cached for the life of the process.
 */
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import type { DbOrTx } from "@/lib/db/client";
import { artifactMeta, blobs, pages, versions } from "@/lib/db/schema";
import { blobStore } from "@/lib/files/store";
import { deliveredDoc } from "@/lib/outsiders/render";
import { cutDelivery, itemById, itemView, referenceOf, type ItemView, type Reader, type RoomItemRow } from "@/lib/rooms/deliver";
import type { RoomRow } from "@/lib/rooms/rooms";
import { docSections, HOME_KEY, type Block, type DocSection } from "./track";

export interface Part {
  id: string;
  title: string;
}

export interface ServedItem {
  key: string;
  item: RoomItemRow | null;
  cut: "open" | "locked" | null;
  version: number | null;
  /** A reference's pinned SHA-256, which the visit keeps as the hash it was shown. */
  sha256: string | null;
  parts: Part[];
}

const cache = new Map<string, Part[]>();
const remember = (key: string, parts: Part[]) => {
  if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  cache.set(key, parts);
  return parts;
};

interface JsonNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: JsonNode[];
  text?: string;
}
// Blocks inside a block (a list's items, a quote's paragraphs) are words apart; the runs of one line are not.
const textOf = (n: JsonNode): string => (n.text ?? "") + (n.content ?? []).map(textOf).join((n.content ?? []).some((c) => c.text !== undefined) ? "" : " ");

/** A doc's top-level blocks as the room draws them (lib/outsiders/render.ts), each a heading's level or 0. */
export function docBlocks(markdown: string): Block[] {
  const json = deliveredDoc(markdown, () => null) as JsonNode;
  return (json.content ?? []).map((n) => ({ level: n.type === "heading" ? Number(n.attrs?.level ?? 0) : 0, text: textOf(n) }));
}

export function docSectionsOf(markdown: string): DocSection[] {
  return docSections(docBlocks(markdown));
}

async function pdfPages(hash: string): Promise<Part[]> {
  const hit = cache.get(`pdf:${hash}`);
  if (hit) return hit;
  try {
    const chunks: Buffer[] = [];
    for await (const c of (await blobStore().read(hash)) as Readable) chunks.push(Buffer.from(c as Uint8Array));
    return await rememberPdf(hash, Buffer.concat(chunks));
  } catch {
    // A PDF that cannot be read has no pages to count: its time counts on the item alone.
    return [];
  }
}

/** A PDF's pages, counted from its bytes and kept by their SHA-256 (a blob's hash, or a reference's pinned one). */
export async function rememberPdf(sha256: string, bytes: Uint8Array): Promise<Part[]> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    return remember(`pdf:${sha256}`, Array.from({ length: doc.getPageCount() }, (_, i) => ({ id: String(i + 1), title: `Page ${i + 1}` })));
  } catch {
    return [];
  }
}

async function partsOf(db: DbOrTx, view: ItemView): Promise<Part[]> {
  if (view.state === "locked") return [{ id: "locked", title: "Not open yet" }];
  if (view.state === "reference") return cache.get(`pdf:${view.reference.sha256}`) ?? [];
  if (view.state !== "open") return [];
  const { page, version } = view;
  if (page.kind === "doc") {
    const hit = cache.get(`doc:${version.id}`);
    return hit ?? remember(`doc:${version.id}`, docSectionsOf(version.markdown ?? "").map(({ id, title }) => ({ id, title })));
  }
  if (page.kind === "artifact") {
    const hit = cache.get(`art:${version.id}`);
    if (hit) return hit;
    const [meta] = await db.select({ sections: artifactMeta.sections }).from(artifactMeta).where(and(eq(artifactMeta.organisationId, page.organisationId), eq(artifactMeta.versionId, version.id)));
    return remember(`art:${version.id}`, (meta?.sections ?? []).map((s) => ({ id: s.id, title: s.title })));
  }
  if (version.blob?.contentType === "application/pdf") return pdfPages(version.blob.hash);
  return [];
}

/** The item a call names, as this reader is served it now; null for a key that is no live item of the room. */
export async function servedItem(db: DbOrTx, room: RoomRow, reader: Reader, key: string): Promise<ServedItem | null> {
  if (key === HOME_KEY) return { key, item: null, cut: null, version: null, sha256: null, parts: [] };
  const item = await itemById(db, room, key);
  if (!item) return null;
  const view = await itemView(db, room, reader, item);
  const parts = await partsOf(db, view);
  if (view.state === "open") return { key, item, cut: view.cut, version: view.version.number, sha256: null, parts };
  // A reference's beats never ask the source again: they count time, and serve nothing.
  if (view.state === "reference") return { key, item, cut: "open", version: null, sha256: view.reference.sha256, parts };
  return { key, item, cut: view.state === "locked" ? "locked" : null, version: null, sha256: null, parts };
}

/** For the room's managers' report alone, never served to a visitor. */
async function versionParts(db: DbOrTx, organisationId: string, pageId: string, number: number): Promise<Part[]> {
  const [v] = await db
    .select({ id: versions.id, markdown: versions.markdown, blobHash: versions.blobHash, purgedAt: versions.purgedAt, kind: pages.kind, contentType: blobs.contentType })
    .from(versions)
    .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
    .leftJoin(blobs, eq(blobs.hash, versions.blobHash))
    .where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId), eq(versions.number, number)));
  if (!v || v.purgedAt) return [];
  if (v.kind === "doc") return cache.get(`doc:${v.id}`) ?? remember(`doc:${v.id}`, docSectionsOf(v.markdown ?? "").map(({ id, title }) => ({ id, title })));
  if (v.kind === "artifact") {
    const hit = cache.get(`art:${v.id}`);
    if (hit) return hit;
    const [meta] = await db.select({ sections: artifactMeta.sections }).from(artifactMeta).where(and(eq(artifactMeta.organisationId, organisationId), eq(artifactMeta.versionId, v.id)));
    return remember(`art:${v.id}`, (meta?.sections ?? []).map((s) => ({ id: s.id, title: s.title })));
  }
  return v.blobHash && v.contentType === "application/pdf" ? pdfPages(v.blobHash) : [];
}

/**
 * For the owner's report, never a gate's say. A room that keeps up showed other versions before, so parts
 * only those had (`shown`) are added, and time counted against them is still named.
 */
export async function openCutParts(db: DbOrTx, room: RoomRow, item: RoomItemRow, sources: ReadonlySet<string>, shown: readonly number[] = []): Promise<Part[]> {
  const reference = referenceOf(item);
  if (reference) return partsOf(db, { state: "reference", item, reference });
  const newest = room.keepsUp === true;
  const open = await cutDelivery(db, room, sources, item.pageId, item.versionId, newest);
  const now = open.ok ? await partsOf(db, { state: "open", item, cut: "open", page: open.page, version: open.version }) : [];
  if (!newest || !item.pageId) return now;
  const out = [...now];
  const have = new Set(out.map((p) => p.id));
  for (const number of [...new Set(shown)].sort((a, b) => b - a)) {
    if (open.ok && number === open.version.number) continue;
    for (const part of await versionParts(db, room.organisationId, item.pageId, number)) {
      if (have.has(part.id)) continue;
      have.add(part.id);
      out.push(part);
    }
  }
  return out;
}
