/**
 * How a room's files leave (design §11.7): an item's bytes for its preview, its download
 * (counted, as the old data room counted `deck.pdf`), and, for a PDF with the watermark on, a copy stamped
 * with the visitor's address. A stamped PDF is made per request and never stored; one that cannot be
 * stamped is not served unstamped. A reference's bytes (0041, ./references/stream.ts) leave the same way, asked of
 * their source at every request and never stored; a refusal is one neutral line.
 */
import { Readable } from "node:stream";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { roomEvents, roomItems, visits } from "@/lib/db/schema";
import { serveBlob } from "@/lib/files/serve";
import type { BlobStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { stampLine } from "./controls";
import { itemById, itemView, type ItemView } from "./deliver";
import { REFERENCE_UNAVAILABLE } from "./references/deliver";
import { referenceBytes, type ReferenceView } from "./references/stream";
import { openVisit, type RoomVisit } from "./visitor";
import { stampPdf } from "./watermark";

type Open = Extract<ItemView, { state: "open" }>;

const SAFE = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; sandbox", "x-robots-tag": "noindex, nofollow" };

/** The same 404 for every room address that does not open, naming no room (a route's answer; pages draw not-found.tsx). */
export function roomNotFound(): Response {
  const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>This link is not active</title></head><body><main><h1>This link is not active</h1><p>It may have been mistyped, or replaced by a newer one. Ask the person who sent it to you for a fresh link.</p></main></body></html>`;
  return new Response(html, { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...SAFE } });
}

/** `attachment; filename="…"`, the old room's exact form for a plain name, with RFC 6266's UTF-8 name added only when it needs one. */
export function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return ascii === name ? `attachment; filename="${name}"` : `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

async function bytesOf(store: BlobStore, hash: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of (await store.read(hash)) as Readable) chunks.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks);
}

/** The name a download is saved under when the item names none: its title, and the extension its file has. */
export function savedAs(title: string, fileName: string | null | undefined): string {
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(fileName ?? "")?.[0] ?? "";
  const base = title.replace(/[\r\n/\\]/g, " ").trim() || "file";
  return ext && !base.toLowerCase().endsWith(ext.toLowerCase()) ? `${base}${ext}` : base;
}

const stamps = (view: Open) => view.item.watermark && view.version.blob?.contentType === "application/pdf";

/** The file an item serves, inline for its preview or as a download, stamped when its watermark is on. */
export async function serveItemFile(store: BlobStore, view: Open, request: Request, opts: { download: boolean; address: string; fileName?: string | null }): Promise<Response> {
  const blob = view.version.blob;
  if (!blob) return roomNotFound();
  // Blank "Saved as": the item's own title with its file's extension, so "Proposal deck" saves as "Proposal deck.pdf".
  const name = opts.fileName || savedAs(view.item.title, view.version.fileName ?? view.page.title);
  if (!stamps(view)) {
    if (!opts.download) return serveBlob(store, { ...blob, fileName: name }, request, { download: false });
    const body = Readable.toWeb((await store.read(blob.hash)) as Readable) as ReadableStream<Uint8Array>;
    return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: { "content-type": blob.contentType, "content-length": String(blob.size), "content-disposition": attachment(name), "cache-control": "no-store", ...SAFE } });
  }
  let stamped: Uint8Array;
  try {
    stamped = await stampPdf(await bytesOf(store, blob.hash), stampLine(opts.address, new Date()));
  } catch (err) {
    console.error("[rooms] a PDF could not be stamped, so it is not served", err);
    return new Response("This file cannot be opened right now.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SAFE } });
  }
  return new Response(request.method === "HEAD" ? null : new Uint8Array(stamped), {
    status: 200,
    headers: { "content-type": "application/pdf", "content-length": String(stamped.byteLength), "content-disposition": opts.download ? attachment(name) : `inline; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_")}"`, "cache-control": "no-store", ...SAFE },
  });
}

/** A download counted in the room's log (`room_events`), as the old room counted its deck: on the visit still open, if one is. */
export async function countDownload(db: DbOrTx, view: Open | ReferenceView, room: { id: string; organisationId: string }, inviteeId: string, via: string): Promise<void> {
  const [open] = await db.select({ id: visits.id }).from(visits).where(and(eq(visits.inviteeId, inviteeId), isNull(visits.endedAt))).orderBy(desc(visits.lastBeatAt)).limit(1);
  const data = view.state === "open" ? { cut: view.cut, version: view.version.number, via } : { cut: "open", sha256: view.reference.sha256, via };
  await db.insert(roomEvents).values({ id: newId("rev"), organisationId: room.organisationId, roomId: room.id, inviteeId, itemId: view.item.id, visitId: open?.id ?? null, kind: "download", data });
}

type OpenVisit = Extract<RoomVisit, { step: "open" }>;

/** What a visitor is told when a reference's source says no, whatever the reason (the owner sees the code). */
function referenceUnavailable(): Response {
  return new Response(`${REFERENCE_UNAVAILABLE}.`, { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SAFE } });
}

/**
 * A reference's file, inline for the PDF viewer (a PDF only) or as a download, stamped when its watermark is on:
 * the source asked again, the bytes checked against the pinned hash, and nothing kept.
 */
export async function serveReference(db: DbOrTx, v: OpenVisit, view: ReferenceView, request: Request, opts: { download: boolean; count: boolean; via: string; fileName?: string | null }): Promise<Response> {
  const got = await referenceBytes(db, v, view);
  if (!got.ok) return referenceUnavailable();
  if (!opts.download && !got.pdf) return roomNotFound();
  if (opts.download && opts.count) await countDownload(db, view, v.room, v.invitee.id, opts.via);
  let body = got.bytes;
  if (view.item.watermark && got.pdf) {
    try {
      body = await stampPdf(Buffer.from(got.bytes), stampLine(v.reader.email, new Date()));
    } catch (err) {
      console.error("[rooms] a referenced PDF could not be stamped, so it is not served", err);
      return new Response("This file cannot be opened right now.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...SAFE } });
    }
  }
  const name = opts.fileName || `${view.reference.title.replace(/[\r\n/\\]/g, " ")}${got.pdf && !/\.pdf$/i.test(view.reference.title) ? ".pdf" : ""}`;
  const plain = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(request.method === "HEAD" ? null : new Uint8Array(body), {
    status: 200,
    headers: {
      "content-type": got.pdf ? "application/pdf" : "application/octet-stream",
      "content-length": String(body.byteLength),
      "content-disposition": opts.download ? attachment(name) : `inline; filename="${plain}"`,
      "cache-control": "no-store",
      ...SAFE,
    },
  });
}

/**
 * A download address (`/r/<t>/<name>`): the file of whichever cut the item's gate allows this invitee now,
 * as an attachment named as the item says, counted unless `count` is off (a HEAD). An item with downloads
 * off, a gated item with no locked cut, anything that is not a file, and every name that is not a live
 * item's download address answer the same 404.
 */
export async function answerDownload(db: DbOrTx, store: BlobStore, at: { token: string; cookie: string | undefined; name: string }, request: Request, count: boolean): Promise<Response> {
  const v = await openVisit(db, at.token, at.cookie);
  if (!v) return roomNotFound();
  const [item] = await db.select().from(roomItems).where(and(eq(roomItems.roomId, v.room.id), isNull(roomItems.removedAt), sql`lower(${roomItems.downloadAlias}) = lower(${at.name})`));
  if (!item || !item.downloads) return roomNotFound();
  const view = await itemView(db, v.room, v.reader, item);
  // A preview counts nothing, and asks no other product for a reference (0044).
  if (view.state === "reference") return v.preview ? roomNotFound() : serveReference(db, v, view, request, { download: true, count, via: at.name, fileName: item.downloadName });
  if (view.state !== "open" || view.page.kind !== "file") return roomNotFound();
  if (count && !v.preview) await countDownload(db, view, v.room, v.invitee.id, at.name);
  return serveItemFile(store, view, request, { download: true, address: v.reader.email, fileName: item.downloadName });
}

/** `/r/<t>/file/<item>[?download=1]`: the item's file for its preview (byte ranges), or a counted download where it allows one. */
export async function answerItemFile(db: DbOrTx, store: BlobStore, at: { token: string; cookie: string | undefined; itemId: string }, request: Request): Promise<Response> {
  const v = await openVisit(db, at.token, at.cookie);
  if (!v) return roomNotFound();
  const item = await itemById(db, v.room, at.itemId);
  if (!item) return roomNotFound();
  const view = await itemView(db, v.room, v.reader, item);
  const download = new URL(request.url).searchParams.get("download") === "1";
  if (download && !item.downloads) return roomNotFound();
  if (view.state === "reference") return v.preview ? roomNotFound() : serveReference(db, v, view, request, { download, count: download, via: "file", fileName: download ? item.downloadName : null });
  if (view.state !== "open" || view.page.kind !== "file") return roomNotFound();
  if (download && !v.preview) await countDownload(db, view, v.room, v.invitee.id, "file");
  return serveItemFile(store, view, request, { download, address: v.reader.email, fileName: download ? item.downloadName : null });
}
