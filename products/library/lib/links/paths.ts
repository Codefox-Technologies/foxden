/**
 * Links between mirrored files by their paths. A page keeps each such link as written
 * (`links.target_path`), and every run resolves its space's path links again at its end, in the
 * transaction that rewrites `mirror_files`, since only then is every file's place known. A path the mirror
 * does not hold stays unresolved and is never offered to be written as a page: it names no title. In any
 * other doc a relative link names a file on someone's disk, so it is not kept.
 */
import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { lockLinks } from "./write";

/**
 * From the repository's root, or from there with a leading `/`. Null when it climbs out of the repository,
 * or names a folder rather than a file.
 */
export function resolveFilePath(from: string, target: string): string | null {
  if (target.endsWith("/")) return null;
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

/** The caller has just rewritten `mirror_files` in this transaction. Answers how many links changed. */
export async function resolveMirrorLinks(tx: Tx, spaceId: string): Promise<number> {
  await lockLinks(tx, [spaceId]);
  const rows = (await tx.execute(sql`
    SELECT l.from_page_id, l.ordinal, l.target_path, l.to_page_id, mf.path AS from_path
      FROM links l JOIN mirror_files mf ON mf.page_id = l.from_page_id
     WHERE mf.space_id = ${spaceId} AND l.target_path IS NOT NULL`)) as unknown as Array<{
    from_page_id: string;
    ordinal: number;
    target_path: string;
    to_page_id: string | null;
    from_path: string;
  }>;
  if (!rows.length) return 0;
  const files = new Map(
    ((await tx.execute(sql`SELECT path, page_id FROM mirror_files WHERE space_id = ${spaceId}`)) as unknown as Array<{ path: string; page_id: string }>).map((f) => [f.path, f.page_id]),
  );
  const changed = rows.flatMap((r) => {
    const at = resolveFilePath(r.from_path, r.target_path);
    const to = (at && files.get(at)) ?? null;
    return to === r.to_page_id ? [] : [{ from: r.from_page_id, ordinal: r.ordinal, to }];
  });
  if (!changed.length) return 0;
  await tx.execute(sql`
    UPDATE links l SET to_page_id = c.to_page_id
      FROM unnest(${sql.param(changed.map((c) => c.from))}::text[], ${sql.param(changed.map((c) => c.ordinal))}::int[], ${sql.param(changed.map((c) => c.to))}::text[])
           AS c(from_page_id, ordinal, to_page_id)
     WHERE l.from_page_id = c.from_page_id AND l.ordinal = c.ordinal`);
  return changed.length;
}
