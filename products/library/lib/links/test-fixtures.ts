/**
 * What the links and search tests build on: pages made the way the shell makes them, and text saved
 * through the write path (`writePage`), so the index is filled exactly as it is in use.
 */
import { and, asc, eq } from "drizzle-orm";
import { expect } from "vitest";
import { getDb } from "@/lib/db/client";
import { links, pageSearch } from "@/lib/db/schema";
import { createPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { write } from "@/lib/write/test-fixtures";

export const db = () => getDb();

/** Saves `markdown` as the page's next version, as `viewer`, and insists it landed. */
export async function save(viewer: Viewer, pageId: string, markdown: string): Promise<void> {
  const result = await write({ organisationId: viewer.organisationId, pageId, userId: viewer.id }, markdown);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
}

/** A new page in `spaceId`, made by `viewer`, holding `markdown` when given. */
export async function page(viewer: Viewer, spaceId: string, title: string, markdown?: string, parentId?: string): Promise<string> {
  const { id } = await createPage(db(), viewer, { spaceId, title, parentId });
  if (markdown !== undefined) await save(viewer, id, markdown);
  return id;
}

/** The page's live links, in order: what each resolved to. */
export async function linkRows(pageId: string) {
  return db().select().from(links).where(eq(links.fromPageId, pageId)).orderBy(asc(links.ordinal));
}

export async function searchRow(organisationId: string, pageId: string) {
  const [row] = await db().select().from(pageSearch).where(and(eq(pageSearch.organisationId, organisationId), eq(pageSearch.pageId, pageId)));
  return row;
}
