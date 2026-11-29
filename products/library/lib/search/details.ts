/**
 * What a search result says beside its match (the search page): the page it sits under, and who wrote its newest
 * version. Read for the hits the search already found, and again under the reader's own rights: a page they cannot
 * open is absent, whatever id was asked for. A page and the page above it are in one space, so a reader of one reads
 * the other's title.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces, users } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";

export interface HitDetails {
  /** The page it sits under; null at the top of its space, or where that page is in the trash. */
  parent: { id: string; title: string } | null;
  /** Who wrote the newest version: a person's or an agent's name, or null where nobody here is named. */
  by: string | null;
  /** The newest version was written by an AI (an MCP write). */
  ai: boolean;
}

export async function hitDetails(db: DbOrTx, viewer: Viewer, ids: readonly string[]): Promise<Map<string, HitDetails>> {
  if (!ids.length) return new Map();
  const parent = alias(pages, "parent");
  const newest = (column: string) => sql.raw(`(SELECT ${column} FROM versions v WHERE v.page_id = "pages"."id" ORDER BY v.number DESC LIMIT 1)`);
  const rows = await db
    .select({ id: pages.id, parentId: parent.id, parentTitle: parent.title, by: users.name, channel: sql<string | null>`${newest("v.channel")}` })
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .leftJoin(parent, and(eq(parent.id, pages.parentId), isNull(parent.trashedAt)))
    .leftJoin(users, eq(users.id, sql`${newest("v.author_ids[1]")}`))
    .where(and(inArray(pages.id, [...ids]), eq(pages.organisationId, viewer.organisationId), readableSpace(viewer)));
  return new Map(rows.map((r) => [r.id, { parent: r.parentId && r.parentTitle != null ? { id: r.parentId, title: r.parentTitle } : null, by: r.by, ai: r.channel === "mcp" }]));
}

/** The words of a search as they may show in a title: letters and digits, two or more, each once. */
export function titleWords(q: string): string[] {
  return [...new Set((q.slice(0, 500).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => w !== "or"))];
}

/** A title as runs, `hit` where a word of the search begins one of its words (as the search itself matches a prefix). */
export function titleParts(title: string, q: string): Array<{ text: string; hit: boolean }> {
  const words = titleWords(q);
  if (!words.length) return [{ text: title, hit: false }];
  const at = new RegExp(`(?<![\\p{L}\\p{N}])(${words.sort((a, b) => b.length - a.length).join("|")})`, "giu");
  const parts: Array<{ text: string; hit: boolean }> = [];
  let from = 0;
  for (const m of title.matchAll(at)) {
    if (m.index > from) parts.push({ text: title.slice(from, m.index), hit: false });
    parts.push({ text: m[0], hit: true });
    from = m.index + m[0].length;
  }
  if (from < title.length) parts.push({ text: title.slice(from), hit: false });
  return parts;
}
