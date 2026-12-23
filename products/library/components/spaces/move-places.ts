import type { PageGlyph } from "@/components/kinds";

export interface PlaceNode {
  id: string;
  parentId: string | null;
  title: string;
  /** A file's page is its preview, with nowhere to show pages inside it, so nothing is put inside one. */
  file: boolean;
}

/**
 * The top of the space, or any page that is not one of those moving nor inside one of them, each named by
 * its path ("Calls / 2026") in the tree's order.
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

/** Not the folder itself nor the pages above it: it cannot hold the page it sits in. */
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

const placeNodes = (nodes: ReadonlyArray<{ id: string; parentId: string | null; title: string; glyph: PageGlyph }>): PlaceNode[] =>
  nodes.map((n) => ({ id: n.id, parentId: n.parentId, title: n.title, file: n.glyph !== "doc" && n.glyph !== "folder" && n.glyph !== "artifact" }));

export const placesOf = (nodes: Parameters<typeof placeNodes>[0], moving: readonly string[], spaceName: string) => placesIn(placeNodes(nodes), moving, spaceName);
