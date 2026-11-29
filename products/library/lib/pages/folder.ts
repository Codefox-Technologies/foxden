import type { PageKind } from "@/lib/db/schema";

/**
 * What a folder is, said once (design §7.1): a doc with no text of its own that holds pages, or that
 * was made to hold them (New folder, an importer's folder: `pages.made_as_folder`, 0017) and holds
 * none yet. Every page can hold pages; a folder is the one that holds nothing else. The page list,
 * home, search, the trash and the page view all ask this, each from facts its own query read
 * (`lib/pages/overview.ts`), so a page's glyph and what its page shows never disagree.
 */
export interface FolderFacts {
  kind: PageKind;
  /** Its newest version has no text (an import's folder, a page just started). */
  empty: boolean;
  /** A live session is open on it, which may hold text no version has yet (§6.2): someone is writing it. */
  live: boolean;
  /** It holds live pages. */
  holdsPages: boolean;
  madeAsFolder: boolean;
}

export function isFolder(page: FolderFacts): boolean {
  return page.kind === "doc" && page.empty && !page.live && (page.holdsPages || page.madeAsFolder);
}
