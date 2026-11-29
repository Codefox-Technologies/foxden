import type { PageGlyph } from "@/components/kinds";

/** A page as the places it may go are worked out from: where it sits, and whether it can hold pages. */
export interface PlaceNode {
  id: string;
  parentId: string | null;
  title: string;
  /** A file's page is its preview, with nowhere to show pages inside it, so nothing is put inside one. */
  file: boolean;
}

/**
 * Where pages may go in their own space: the top of it, or inside any page that is not one of them and not inside one
 * of them (a page cannot move inside itself), each named by its path ("Calls / 2026") in the tree's order. The row
 * menu's Move and the bulk bar's "Move within this space" read it (putting an existing page into a folder
 * took a drag in the sidebar, or keys only the shortcut sheet named). Pure, so Node's tests read it.
 */
export function placesIn(nodes: readonly PlaceNode[], moving: readonly string[], spaceName: string): Array<{ id: string; label: string }> {
  const skip = new Set(moving);
  const out: Array<{ id: string; label: string }> = [{ id: "", label: `The top of ${spaceName}` }];
  const walk = (parentId: string | null, path: string[]) => {
    for (const n of nodes.filter((x) => x.parentId === parentId)) {
      if (skip.has(n.id)) continue;
      if (!n.file) out.push({ id: n.id, label: [...path, n.title].join(" / ") });
      walk(n.id, [...path, n.title]);
    }
  };
  walk(null, []);
  return out;
}

/**
 * The pages a folder may take in: every page of its space but the folder itself and the pages above it (it cannot hold
 * the page it sits in), and those already directly inside it, each named by its path. The empty folder's "Add existing
 * pages" reads it.
 */
export function pagesForFolder(nodes: readonly PlaceNode[], folderId: string): Array<{ id: string; label: string }> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const above = new Set<string>();
  for (let at: string | null = folderId; at; at = byId.get(at)?.parentId ?? null) above.add(at);
  const out: Array<{ id: string; label: string }> = [];
  const walk = (parentId: string | null, path: string[]) => {
    for (const n of nodes.filter((x) => x.parentId === parentId)) {
      if (!above.has(n.id) && n.parentId !== folderId) out.push({ id: n.id, label: [...path, n.title].join(" / ") });
      walk(n.id, [...path, n.title]);
    }
  };
  walk(null, []);
  return out;
}

/** A list's rows as places: a row whose glyph is a file's (a PDF, a Word file, an image, any other file) holds no pages. */
export const placeNodes = (nodes: ReadonlyArray<{ id: string; parentId: string | null; title: string; glyph: PageGlyph }>): PlaceNode[] =>
  nodes.map((n) => ({ id: n.id, parentId: n.parentId, title: n.title, file: n.glyph !== "doc" && n.glyph !== "folder" && n.glyph !== "artifact" }));

/** `placesIn` over a list's rows. */
export const placesOf = (nodes: Parameters<typeof placeNodes>[0], moving: readonly string[], spaceName: string) => placesIn(placeNodes(nodes), moving, spaceName);
