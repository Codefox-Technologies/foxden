import type { SpaceTreeNode } from "@/components/spaces/SpaceTree";
import { DayMonth } from "@/components/LocalTime";

/**
 * What a space's or a folder's head says of its pages (den canon v9, 10: a head sentence agrees with the table
 * under it). The table itself is PageTable.tsx (ruling C).
 */

export type SpaceRow = { node: SpaceTreeNode; inside: number };

/** Each top-level page, with how many pages it holds at any depth. */
export function topRows(nodes: readonly SpaceTreeNode[]): SpaceRow[] {
  const kids = new Map<string, SpaceTreeNode[]>();
  for (const n of nodes) if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  const size = (id: string): number => (kids.get(id) ?? []).reduce((sum, c) => sum + 1 + size(c.id), 0);
  return nodes.filter((n) => n.parentId === null).map((node) => ({ node, inside: size(node.id) }));
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const list = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : (parts[0] ?? ""));

/**
 * A folder's sentence: how many pages it holds at any depth, of what kind, and when anything in it last changed
 * ("17 pages inside: 9 docs and 8 files · last changed 27 Oct").
 */
export function FolderSentence({ nodes }: { nodes: readonly SpaceTreeNode[] }) {
  if (!nodes.length) return <>Nothing inside yet.</>;
  const pages = nodes.filter((n) => n.glyph !== "folder");
  const folders = nodes.length - pages.length;
  const docs = pages.filter((n) => n.glyph === "doc").length;
  const artifacts = pages.filter((n) => n.glyph === "artifact").length;
  const files = pages.length - docs - artifacts;
  const what = list([folders ? count(folders, "folder", "folders") : "", docs ? count(docs, "doc", "docs") : "", files ? count(files, "file", "files") : "", artifacts ? count(artifacts, "interactive page", "interactive pages") : ""].filter(Boolean));
  const last = nodes.map((n) => n.changedAt).filter((d): d is string => !!d).sort().pop();
  return (
    <>
      {count(nodes.length, "page", "pages")} inside: {what}
      {last && (
        <>
          {" · last changed "}
          <DayMonth at={last} />
        </>
      )}
    </>
  );
}
