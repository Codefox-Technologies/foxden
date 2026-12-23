/**
 * Written in the version's own transaction, so a save's search and backlinks are right at once and a
 * rolled back write leaves no trace. The title and aliases reach `page_search` through a trigger on
 * `pages`.
 */
import { desc, eq, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { links, pageSearch, versions } from "@/lib/db/schema";
import { propertyIndex, readProperties } from "@/lib/doc/front-matter";
import { parseDoc } from "@/lib/links/parse";
import { writeLinks } from "@/lib/links/write";
import { forgetVectors } from "./hybrid-settings";

export interface DocVersion {
  id: string;
  organisationId: string;
  pageId: string;
  number: number;
  markdown: string;
}

/** The marks `ts_headline` puts around a hit in a snippet; never in indexed text. */
export const HIT_START = "\u0001";
export const HIT_END = "\u0002";
const clean = (text: string) => text.replace(/[\u0001\u0002]/g, "");

interface SearchText {
  version: { id: string; number: number };
  tags: string[];
  headings: string;
  body: string;
  /** A file whose text could not be read, and why (`file_texts.reason`). */
  unsearchable: string | null;
  /** Its front matter, as the index holds it (0069, `propertyIndex`); a file has none. */
  properties: Record<string, string[]>;
}

async function writeText(tx: Tx, organisationId: string, pageId: string, t: SearchText): Promise<void> {
  await tx.execute(sql`
    INSERT INTO page_search (page_id, organisation_id, space_id, kind, trashed, title, aliases, version, changed_at, author_ids, tags, headings, body, unsearchable, properties)
    SELECT p.id, p.organisation_id, p.space_id, p.kind, p.trashed_at IS NOT NULL, p.title, p.aliases, ${t.version.number},
           (SELECT created_at FROM versions WHERE id = ${t.version.id}),
           (SELECT coalesce(array_agg(DISTINCT a), '{}') FROM versions v, unnest(v.author_ids) AS a WHERE v.page_id = p.id),
           ${sql.param(t.tags)}::text[], ${clean(t.headings)}, ${clean(t.body)}, ${t.unsearchable}, ${JSON.stringify(t.properties)}::jsonb
      FROM pages p WHERE p.id = ${pageId} AND p.organisation_id = ${organisationId}
    ON CONFLICT (page_id) DO UPDATE SET version = EXCLUDED.version, changed_at = EXCLUDED.changed_at, author_ids = EXCLUDED.author_ids,
      tags = EXCLUDED.tags, headings = EXCLUDED.headings, body = EXCLUDED.body, unsearchable = EXCLUDED.unsearchable, properties = EXCLUDED.properties`);
}

/** A doc's new version: its links and its text. The caller holds the page lock (the write path's contract). */
export async function indexDocVersion(tx: Tx, v: DocVersion): Promise<void> {
  const parsed = parseDoc(v.markdown);
  await writeLinks(tx, { organisationId: v.organisationId, pageId: v.pageId, version: v.number }, parsed.links);
  await writeText(tx, v.organisationId, v.pageId, {
    version: v,
    tags: parsed.tags,
    headings: parsed.headings.join("\n"),
    body: parsed.body,
    unsearchable: null,
    properties: propertyIndex(readProperties(v.markdown)),
  });
}

/** `file_texts.reason` in the words search shows a person. */
const NOT_SCANNED_WORDS: Record<string, string> = {
  "too-large": "too large to read (only the first 10 MB is read)",
  "no-text-layer": "no text layer (a scanned image; there is no OCR yet)",
  "unsupported-type": "a kind of file Vulpes cannot read",
  failed: "could not be read",
};

/**
 * Call it in the transaction that makes the version, and again in the one that writes its `file_texts`
 * row. A call for an older version than the latest changes nothing.
 */
export async function indexFileVersion(tx: Tx, input: { organisationId: string; versionId: string }): Promise<void> {
  const [row] = (await tx.execute(sql`
    SELECT v.id, v.page_id, v.number, ft.status, ft.reason, ft.text
      FROM versions v
      LEFT JOIN file_texts ft ON ft.organisation_id = v.organisation_id AND ft.version_id = v.id
     WHERE v.organisation_id = ${input.organisationId} AND v.id = ${input.versionId}
       AND v.number = (SELECT max(number) FROM versions WHERE page_id = v.page_id)`)) as unknown as Array<{
    id: string;
    page_id: string;
    number: number;
    status: string | null;
    reason: string | null;
    text: string | null;
  }>;
  if (!row) return;
  await tx.delete(links).where(eq(links.fromPageId, row.page_id));
  await writeText(tx, input.organisationId, row.page_id, {
    version: { id: row.id, number: row.number },
    tags: [],
    headings: "",
    body: row.status === "scanned" ? (row.text ?? "") : "",
    unsearchable: row.status === "not-scanned" ? (NOT_SCANNED_WORDS[row.reason ?? ""] ?? "not scanned") : null,
    properties: {},
  });
}

/**
 * Under the page lock, from the purge's transaction. Text a version left unpurged still holds is taken out
 * of the index too.
 */
export async function purgeIndexText(tx: Tx, target: { organisationId: string; pageId: string; text: string; replacement: string }): Promise<void> {
  const [latest] = await tx
    .select({ id: versions.id, number: versions.number, markdown: versions.markdown })
    .from(versions)
    .where(eq(versions.pageId, target.pageId))
    .orderBy(desc(versions.number))
    .limit(1);
  if (latest?.markdown != null) await indexDocVersion(tx, { ...latest, markdown: latest.markdown, organisationId: target.organisationId, pageId: target.pageId });
  else if (latest) await indexFileVersion(tx, { organisationId: target.organisationId, versionId: latest.id });
  const { text, replacement } = target;
  await tx
    .update(pageSearch)
    .set({ body: sql`replace(${pageSearch.body}, ${text}, ${replacement})`, headings: sql`replace(${pageSearch.headings}, ${text}, ${replacement})` })
    .where(eq(pageSearch.pageId, target.pageId));
  await tx
    .update(links)
    .set({ context: sql`replace(${links.context}, ${text}, ${replacement})`, heading: sql`replace(${links.heading}, ${text}, ${replacement})` })
    .where(eq(links.fromPageId, target.pageId));
  // Hybrid search's vectors and excerpts were made from text the purge removed: they go, and the extractor embeds
  // what the purge left (0052).
  await forgetVectors(tx, { pageId: target.pageId });
}

/** Rows one pass of `indexMissingProperties` fills. */
export const PROPERTIES_PASS = 500;

/** A row a newer version reindexed meanwhile is left alone. */
export async function indexMissingProperties(db: DbOrTx, limit = PROPERTIES_PASS): Promise<number> {
  const rows = (await db.execute(sql`
    SELECT ps.page_id, ps.version, v.markdown
      FROM page_search ps
      LEFT JOIN versions v ON v.page_id = ps.page_id AND v.number = ps.version
     WHERE ps.properties IS NULL
     ORDER BY ps.page_id
     LIMIT ${limit}`)) as unknown as Array<{ page_id: string; version: number | null; markdown: string | null }>;
  for (const r of rows) {
    const properties = r.markdown === null ? {} : propertyIndex(readProperties(r.markdown));
    await db.execute(sql`
      UPDATE page_search SET properties = ${JSON.stringify(properties)}::jsonb
       WHERE page_id = ${r.page_id} AND properties IS NULL AND version IS NOT DISTINCT FROM ${r.version}::integer`);
  }
  return rows.length;
}
