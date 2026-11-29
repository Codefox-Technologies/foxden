/** Fixtures for templates' tests (lib/templates/*.int.test.ts): a page tree with text, made as the screens make one. */
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { pages, versions } from "@/lib/db/schema";
import { createPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { write } from "@/lib/write/test-fixtures";

/** A doc (or with `folder`, a folder) whose latest version holds `markdown`, written as an import writes it. */
export async function doc(author: Viewer, spaceId: string, title: string, markdown: string, opts: { parentId?: string; folder?: boolean } = {}): Promise<string> {
  const { id } = await createPage(getDb(), author, { spaceId, title, parentId: opts.parentId ?? null, folder: opts.folder });
  if (markdown) {
    const wrote = await write({ organisationId: author.organisationId, pageId: id, userId: author.id }, markdown);
    if (!wrote.ok) throw new Error(wrote.message);
  }
  return id;
}

/** The live pages under a page, by parent then sibling order, with each one's latest version. */
export async function copiedTree(rootId: string) {
  const out: Array<{ id: string; parentId: string | null; title: string; kind: string; madeAsFolder: boolean; templateScope: string | null; versions: Array<typeof versions.$inferSelect> }> = [];
  const walk = async (id: string) => {
    const [p] = await getDb().select().from(pages).where(eq(pages.id, id));
    out.push({ id: p!.id, parentId: p!.parentId, title: p!.title, kind: p!.kind, madeAsFolder: p!.madeAsFolder, templateScope: p!.templateScope, versions: await getDb().select().from(versions).where(eq(versions.pageId, id)).orderBy(versions.number) });
    const kids = await getDb().select({ id: pages.id, sortKey: pages.sortKey }).from(pages).where(and(eq(pages.parentId, id), isNull(pages.trashedAt)));
    for (const k of kids.sort((a, b) => (a.sortKey < b.sortKey ? -1 : 1))) await walk(k.id);
  };
  await walk(rootId);
  return out;
}

/** What the extractor sets once it has read a file and found nothing (lib/files/extract.ts): its version is no longer flagged. */
export async function scannedClean(pageId: string): Promise<void> {
  await getDb().update(versions).set({ credentialFlagged: false }).where(eq(versions.pageId, pageId));
}
