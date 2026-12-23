import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pageDomains, pages, pageVersions } from "@/lib/db/schema";
import { everyPageBlock } from "./document";
import { pageAddress } from "./pages";

/**
 * The page's own address and the block are all a sign-up's answer may lead back to; null otherwise. A post that names
 * any other page (a draft, an archived one, one that shows another form) is a sign-up like any other.
 */
export async function pageShowingForm(dbx: DbOrTx, pageId: unknown, formId: string): Promise<{ pageId: string; address: string; blockId: string } | null> {
  if (typeof pageId !== "string" || !/^pag_[0-9A-Za-z]{16}$/.test(pageId)) return null;
  const [row] = await dbx
    .select({ page: { id: pages.id, slug: pages.slug, isHome: pages.isHome }, host: pageDomains.host, document: pageVersions.document })
    .from(pages)
    .innerJoin(pageVersions, eq(pageVersions.id, pages.liveVersionId))
    .leftJoin(pageDomains, and(eq(pageDomains.id, pages.domainId), isNull(pageDomains.removedAt)))
    .where(and(eq(pages.id, pageId), isNull(pages.archivedAt), sql`${formId} = ANY(${pageVersions.formIds})`))
    .limit(1);
  if (!row) return null;
  const block = [...everyPageBlock(row.document)].find(({ block }) => block.type === "form" && block.formId === formId);
  if (!block) return null;
  return { pageId: row.page.id, address: pageAddress(row.page, row.host ? { host: row.host } : null), blockId: block.block.id };
}
