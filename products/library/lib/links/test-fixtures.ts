/**
 * Pages are made the way the shell makes them and text saved through the write path, so the index is
 * filled exactly as it is in use.
 */
import { asc, eq } from "drizzle-orm";
import { expect } from "vitest";
import { getDb } from "@/lib/db/client";
import { links } from "@/lib/db/schema";
import { createPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { write } from "@/lib/write/test-fixtures";

export const db = () => getDb();

export async function save(viewer: Viewer, pageId: string, markdown: string): Promise<void> {
  const result = await write({ organisationId: viewer.organisationId, pageId, userId: viewer.id }, markdown);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
}

export async function page(viewer: Viewer, spaceId: string, title: string, markdown?: string, parentId?: string): Promise<string> {
  const { id } = await createPage(db(), viewer, { spaceId, title, parentId });
  if (markdown !== undefined) await save(viewer, id, markdown);
  return id;
}

export async function linkRows(pageId: string) {
  return db().select().from(links).where(eq(links.fromPageId, pageId)).orderBy(asc(links.ordinal));
}
