/**
 * A version is read only after the page is found readable, and within that page and organisation, so a
 * number never reaches another page's text. A side over `MAX_DIFF_BYTES` is never read; it, or two
 * versions too different for the bounded diff, is offered for download instead. A credential-flagged
 * version is never offered as a download.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";
import { artifactVersion, readText } from "@/lib/artifacts/read";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { lineDiff, MAX_DIFF_BYTES, type LineDiff } from "@/lib/mcp/diff";
import { getPage, type PageView } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";

export interface ComparedVersion {
  number: number;
  name: string | null;
  createdAt: Date;
}

export type Comparison =
  | { kind: "doc"; page: PageView; from: ComparedVersion; to: ComparedVersion; before: string; after: string; lines: LineDiff }
  | { kind: "source"; page: PageView; from: ComparedVersion; to: ComparedVersion; lines: LineDiff }
  | { kind: "too-large"; page: PageView; from: ComparedVersion; to: ComparedVersion }
  | { kind: "unavailable"; page: PageView; from: ComparedVersion; to: ComparedVersion; message: string };

/**
 * Not built: a file version's extracted text (`file_texts`), for comparing versions as text. Until it is,
 * no file version is compared and the screen says so.
 */
async function fileVersionText(_db: DbOrTx, _versionId: string): Promise<string | null> {
  return null;
}

const UNAVAILABLE = {
  file: "Comparing a file's versions arrives with the text diff of what is read from them.",
};

/** Two versions of a readable page, compared; null when the page is missing or unreadable, or either version is not one of its own. */
export async function compareVersions(db: DbOrTx, viewer: Viewer, pageId: string, from: number, to: number, store: BlobStore = blobStore()): Promise<Comparison | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page) return null;
  const rows = await db
    .select({
      id: versions.id,
      number: versions.number,
      name: versions.name,
      createdAt: versions.createdAt,
      tooLarge: sql<boolean>`coalesce(octet_length(${versions.markdown}) > ${MAX_DIFF_BYTES}, false)`,
      markdown: sql<string | null>`CASE WHEN octet_length(${versions.markdown}) <= ${MAX_DIFF_BYTES} THEN ${versions.markdown} END`,
    })
    .from(versions)
    .where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId), inArray(versions.number, [from, to])));
  const a = rows.find((r) => r.number === from);
  const b = rows.find((r) => r.number === to);
  if (!a || !b) return null;
  const meta = ({ number, name, createdAt }: (typeof rows)[number]): ComparedVersion => ({ number, name, createdAt });
  const sides = { page, from: meta(a), to: meta(b) };
  if (page.kind === "artifact") {
    const [was, now] = await Promise.all([artifactVersion(db, { organisationId: viewer.organisationId, pageId }, from), artifactVersion(db, { organisationId: viewer.organisationId, pageId }, to)]);
    if (!was || !now) return null;
    if (was.entrySize > MAX_DIFF_BYTES || now.entrySize > MAX_DIFF_BYTES) return { kind: "too-large", ...sides };
    const lines = lineDiff(await readText(store, was.entryHash), await readText(store, now.entryHash));
    return lines ? { kind: "source", ...sides, lines } : { kind: "too-large", ...sides };
  }
  let [before, after] = [a.markdown ?? "", b.markdown ?? ""];
  if (page.kind === "file") {
    const [was, now] = [await fileVersionText(db, a.id), await fileVersionText(db, b.id)];
    if (was === null || now === null) return { kind: "unavailable", ...sides, message: UNAVAILABLE.file };
    [before, after] = [was, now];
  } else if (a.tooLarge || b.tooLarge) return { kind: "too-large", ...sides };
  const lines = lineDiff(before, after);
  return lines ? { kind: "doc", ...sides, before, after, lines } : { kind: "too-large", ...sides };
}

export type VersionFile = { ok: true; title: string; number: number; markdown: string } | { ok: false; reason: "not-found" | "flagged" };

/** A doc version's markdown, to download ("too large to compare, download both"). */
export async function versionMarkdown(db: DbOrTx, viewer: Viewer, pageId: string, number: number | "latest"): Promise<VersionFile> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.kind !== "doc") return { ok: false, reason: "not-found" };
  const [row] = await db
    .select({ number: versions.number, markdown: versions.markdown, credentialFlagged: versions.credentialFlagged })
    .from(versions)
    .where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId), number === "latest" ? undefined : eq(versions.number, number)))
    .orderBy(desc(versions.number))
    .limit(1);
  if (!row || row.markdown === null) return { ok: false, reason: "not-found" };
  if (row.credentialFlagged) return { ok: false, reason: "flagged" };
  return { ok: true, title: page.title, number: row.number, markdown: row.markdown };
}
