/**
 * Comparing two versions of a page (design §6.4, §15.4), and the one version download comparing a
 * large doc needs. Both are read only after the page is found readable (`getPage`), and a version is
 * looked up within that page and organisation, so a number never reaches another page's text.
 *
 * - A doc compares as markdown: the reading view (components/history/CompareBody.tsx) highlights the
 *   words added and removed, and the raw diff is `lineDiff`, the MCP tool's.
 * - At most `MAX_DIFF_BYTES` (2 MB) of text a side; beyond it the screen says so and offers both
 *   versions to download. The text of a side over the cap is never read. Two versions that differ in
 *   too many places for `lineDiff`'s bounded diff are offered for download the same way.
 * - A file compares by its extracted text, which arrives with the files work's text diff
 *   (`fileVersionText`, a seam).
 * - An artifact (§10) compares as its HTML source, a line diff (`kind: "source"`), under the same cap.
 * - A credential-flagged version cannot leave Library (§16.4), so it is never offered as a download.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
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
 * SEAM (files): a file version's extracted text, for comparing a file's versions as text (§6.4: "for a
 * PDF, the extracted text as a diff"). The files work keeps it in `file_texts`; until the text diff is
 * built on it, no file version is compared and the screen says when it will be.
 */
export async function fileVersionText(_db: DbOrTx, _versionId: string): Promise<string | null> {
  return null;
}

const UNAVAILABLE = {
  file: "Comparing a file's versions arrives with the text diff of what Vulpes reads from them.",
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

/** A doc version's markdown, to download (§15.4: "too large to compare, download both"). */
export async function versionMarkdown(db: DbOrTx, viewer: Viewer, pageId: string, number: number): Promise<VersionFile> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.kind !== "doc") return { ok: false, reason: "not-found" };
  const [row] = await db
    .select({ markdown: versions.markdown, credentialFlagged: versions.credentialFlagged })
    .from(versions)
    .where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId), eq(versions.number, number)));
  if (!row || row.markdown === null) return { ok: false, reason: "not-found" };
  if (row.credentialFlagged) return { ok: false, reason: "flagged" };
  return { ok: true, title: page.title, number, markdown: row.markdown };
}
