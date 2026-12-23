import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { getDb } from "@/lib/db/client";
import { applyMarkdownToYDoc, yDocToMarkdown } from "@/lib/doc/codec";
import { loadDoc, type LoadedDoc } from "@/lib/doc/log";
import { docState, jobOutbox, pages, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { ClashRanges } from "./clash";
import { blocksOf } from "./merge";
import { appendEdit } from "./session";
import { writePage, type WriteInput } from "./write";

export async function addPage(organisationId: string, spaceId: string, kind: "doc" | "file" = "doc"): Promise<string> {
  const id = newId("pge");
  await getDb().insert(pages).values({ id, organisationId, spaceId, sortKey: "a0", kind, title: id });
  return id;
}

/** An outside write with the defaults most tests want: an import, against the latest version, with a fresh key. */
export async function write(s: { organisationId: string; pageId: string; userId: string }, markdown: string, over: Partial<WriteInput> = {}) {
  const baseVersion = over.baseVersion !== undefined ? over.baseVersion : await latest(s.pageId);
  return writePage({
    actor: { id: s.userId, kind: "person" },
    organisationId: s.organisationId,
    pageId: s.pageId,
    baseVersion,
    markdown,
    channel: "import",
    idempotencyKey: randomId(),
    ...over,
  });
}

export async function latest(pageId: string): Promise<number | null> {
  const [row] = await getDb().select({ n: sql<number | null>`max(${versions.number})` }).from(versions).where(eq(versions.pageId, pageId));
  return row?.n ?? null;
}

export async function versionRows(pageId: string) {
  return getDb().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(versions.number);
}

export async function stateOf(pageId: string) {
  const [row] = await getDb().select().from(docState).where(eq(docState.pageId, pageId));
  return row;
}

export async function events(pageId: string, kind?: string) {
  const rows = await getDb()
    .select()
    .from(jobOutbox)
    .where(and(sql`${jobOutbox.payload}->>'pageId' = ${pageId}`, kind ? eq(jobOutbox.kind, kind) : undefined))
    .orderBy(jobOutbox.createdAt);
  return rows;
}

export function rebuild(loaded: LoadedDoc): Y.Doc {
  const doc = new Y.Doc();
  if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
  for (const { update } of loaded.updates) Y.applyUpdate(doc, update);
  return doc;
}

export async function liveText(pageId: string): Promise<string> {
  return yDocToMarkdown(rebuild(await loadDoc(getDb(), pageId)));
}

export async function type(s: { organisationId: string; pageId: string }, md: string, authorId: string) {
  const loaded = await loadDoc(getDb(), s.pageId);
  return appendEdit(getDb(), { organisationId: s.organisationId, pageId: s.pageId, updates: edits(rebuild(loaded), md), authorId, epoch: loaded.epoch });
}

/** What a doc says, block by block as plain text: how the codec spells it (escapes, a URL's encoding, its tail) aside. */
export function says(md: string): string[] {
  return blocksOf(md).map((b) => b.textContent);
}

/** A clash row's three sides, however the codec ends a passage taken from mid-doc. */
export function sides(ranges: unknown): { base: string; live: string; incoming: string } {
  const r = ranges as ClashRanges;
  return { base: r.base.markdown.trimEnd(), live: r.live.markdown.trimEnd(), incoming: r.incoming.markdown.trimEnd() };
}

export function edits(doc: Y.Doc, md: string): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const keep = (u: Uint8Array) => updates.push(u);
  doc.on("update", keep);
  applyMarkdownToYDoc(doc, md);
  doc.off("update", keep);
  return updates;
}
