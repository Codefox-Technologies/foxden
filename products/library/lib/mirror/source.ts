/**
 * Where a mirrored page lives (§5.7): the words every refusal of a write to it uses, and the source
 * line its page shows, with a link that opens it there when the repository is on GitHub. Pure, so the
 * write path builds a refusal from what `pageAccess` already read.
 */
import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { mirrorFiles, mirrors, pages, versions } from "@/lib/db/schema";

/** A mirror as a refusal names it; null fields for a mirrored space whose mirror is not set up yet. */
export interface MirrorPlace {
  repository: string | null;
  branch: string | null;
  /** The page's file, for a page; null for a space, a folder's page, or a file that left. */
  path: string | null;
}

/** A repository as people read it: its host and path, without the scheme, a user or `.git`. */
export function repoLabel(repository: string): string {
  return repository
    .replace(/^[a-z+]+:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/^([^/:]+):(?!\d)/, "$1/")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

/** `owner/name` when the repository is on GitHub, in any of the forms git takes (https, ssh, scp-like). */
export function githubRepo(repository: string): string | null {
  const m = /^github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(repoLabel(repository));
  return m ? `${m[1]}/${m[2]}` : null;
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** Where to open a file of the mirror, and one of its commits, on GitHub; null elsewhere. */
export function githubLinks(repository: string, branch: string, path: string | null, commit: string | null): { file: string | null; commit: string | null } {
  const gh = githubRepo(repository);
  if (!gh) return { file: null, commit: null };
  return {
    file: path ? `https://github.com/${gh}/blob/${encodePath(branch)}/${encodePath(path)}` : null,
    commit: commit ? `https://github.com/${gh}/commit/${commit}` : null,
  };
}

/** The refusal of any write to a mirrored page or space: it is edited in git, and where. */
export function mirroredRefusal(at: MirrorPlace): string {
  if (!at.repository || !at.branch) return "This space mirrors a git repository: its pages are edited there, never in Vulpes.";
  const where = `${repoLabel(at.repository)} (${at.branch})`;
  return at.path
    ? `This page is mirrored from git: it is ${at.path} in ${where}. Edit it there; each push shows up here.`
    : `This space mirrors ${where}: its pages are edited in git, and each push shows up here.`;
}

/** The mirror a space follows, as a refusal names it. */
export async function spaceMirrorPlace(db: DbOrTx, spaceId: string): Promise<MirrorPlace> {
  const [m] = await db.select({ repository: mirrors.repository, branch: mirrors.branch }).from(mirrors).where(eq(mirrors.spaceId, spaceId));
  return { repository: m?.repository ?? null, branch: m?.branch ?? null, path: null };
}

export interface PageSource {
  repository: string;
  label: string;
  branch: string;
  /** The file it is now; null for a folder's page, or a file deleted from git (its page is in the trash). */
  path: string | null;
  /** The commit its latest version came from. */
  commit: string | null;
  links: { file: string | null; commit: string | null };
}

/** A mirrored page's source line. The caller has checked the viewer can read the page. */
export async function pageSource(db: DbOrTx, pageId: string): Promise<PageSource | null> {
  const [row] = await db
    .select({ repository: mirrors.repository, branch: mirrors.branch, path: mirrorFiles.path })
    .from(pages)
    .innerJoin(mirrors, eq(mirrors.spaceId, pages.spaceId))
    .leftJoin(mirrorFiles, eq(mirrorFiles.pageId, pages.id))
    .where(eq(pages.id, pageId));
  if (!row) return null;
  const [latest] = await db
    .select({ commit: versions.sourceCommit })
    .from(versions)
    .where(and(eq(versions.pageId, pageId), isNotNull(versions.sourceCommit)))
    .orderBy(desc(versions.number))
    .limit(1);
  const commit = latest?.commit ?? null;
  return { ...row, label: repoLabel(row.repository), commit, links: githubLinks(row.repository, row.branch, row.path, commit) };
}
