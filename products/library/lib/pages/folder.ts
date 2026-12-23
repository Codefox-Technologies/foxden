import type { PageKind } from "@/lib/db/schema";

/** Every screen asks this one rule, so a page's glyph and what its page shows never disagree. */
export interface FolderFacts {
  kind: PageKind;
  /** Its newest version has no text (an import's folder, a page just started). */
  empty: boolean;
  /** A live session is open on it, which may hold text no version has yet: someone is writing it. */
  live: boolean;
  /** It holds live pages. */
  holdsPages: boolean;
  madeAsFolder: boolean;
}

export function isFolder(page: FolderFacts): boolean {
  return page.kind === "doc" && page.empty && !page.live && (page.holdsPages || page.madeAsFolder);
}
