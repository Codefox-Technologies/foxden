import { createHash } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { posts, postTemplates, socialDocuments } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { deleteObject, getObjectStream, putObject } from "@/lib/storage";
import { DOCUMENT_MAX_BYTES, DOCUMENT_MAX_PAGES, DOCUMENT_NAME_MAX, DOCUMENT_REFUSE } from "./document-limits";
import type { VideoSource } from "./networks/types";

/**
 * Read for what each is from its own bytes, never its name or the browser's word. A file is never changed in place,
 * so what a person released is what goes.
 */

export type DocumentRow = typeof socialDocuments.$inferSelect;

export interface DocumentView {
  id: string;
  name: string;
  bytes: number;
  pages: number;
  sha256: string;
}

export const viewOfDocument = (d: DocumentRow): DocumentView => ({ id: d.id, name: d.name, bytes: d.bytes, pages: d.pages, sha256: d.sha256 });

function cleanName(raw: unknown): string {
  const base = (typeof raw === "string" ? raw : "").split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const name = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().replace(/\.pdf$/i, "").slice(0, DOCUMENT_NAME_MAX);
  return name || "Document";
}

/** Or the sentence that refuses it. */
export async function inspectPdf(bytes: Uint8Array): Promise<{ pages: number } | Refused> {
  if (!bytes.length) return { error: DOCUMENT_REFUSE.empty };
  if (bytes.length > DOCUMENT_MAX_BYTES) return { error: DOCUMENT_REFUSE.size };
  if (Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") return { error: DOCUMENT_REFUSE.notPdf };
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // The worker run in this thread, imported by name so the standalone server's file trace carries it.
  // @ts-expect-error the worker build ships no types; only its presence is needed.
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  // A copy: pdfjs takes over the buffer it is given.
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0, disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, stopAtErrors: true });
  try {
    const pages = (await task.promise).numPages;
    return pages > DOCUMENT_MAX_PAGES ? { error: DOCUMENT_REFUSE.pages(pages) } : { pages };
  } catch (err) {
    return { error: (err as { name?: string })?.name === "PasswordException" ? DOCUMENT_REFUSE.password : DOCUMENT_REFUSE.unreadable };
  } finally {
    await task.destroy().catch(() => {});
  }
}

const keyOf = (id: string) => `social-documents/${id}`;

/** Anyone may, an assistant included: it goes nowhere until a post is released. */
export async function keepDocument(db: Db, by: User, input: { name?: unknown; bytes: Uint8Array }, now: Date = new Date()): Promise<Refused | DocumentView> {
  const read = await inspectPdf(input.bytes);
  if ("error" in read) return read;
  const id = newId("sdc");
  const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
  await putObject(keyOf(id), bytes);
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(socialDocuments)
        .values({ id, name: cleanName(input.name), bytes: bytes.length, pages: read.pages, sha256: createHash("sha256").update(bytes).digest("hex"), objectKey: keyOf(id), createdBy: by.id, createdAt: now })
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "document.uploaded", targetType: "social_document", targetId: id, meta: { pages: read.pages } });
      return viewOfDocument(row!);
    });
  } catch (err) {
    await deleteObject(keyOf(id)).catch(() => {});
    throw err;
  }
}

export async function documentRow(dbx: DbOrTx, id: string): Promise<DocumentRow | null> {
  const [row] = await dbx.select().from(socialDocuments).where(eq(socialDocuments.id, id)).limit(1);
  return row ?? null;
}

export function documentSource(row: DocumentRow): VideoSource {
  return {
    size: row.bytes,
    async *chunks() {
      const reader = getObjectStream(row.objectKey).getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    },
  };
}

export const documentStream = (row: Pick<DocumentRow, "objectKey">): ReadableStream<Uint8Array> => getObjectStream(row.objectKey);

/** Older than a day, and named by no post and no template. */
export async function sweepDocuments(db: Db, now: Date): Promise<number> {
  const gone = await db
    .delete(socialDocuments)
    .where(and(lt(socialDocuments.createdAt, new Date(now.getTime() - 86_400_000)), sql`NOT EXISTS (SELECT 1 FROM ${posts} WHERE ${posts.document}->>'document_id' = ${socialDocuments.id})`, sql`NOT EXISTS (SELECT 1 FROM ${postTemplates} WHERE ${postTemplates.content}->'document'->>'document_id' = ${socialDocuments.id})`))
    .returning({ key: socialDocuments.objectKey });
  for (const g of gone) await deleteObject(g.key).catch(() => {});
  return gone.length;
}
