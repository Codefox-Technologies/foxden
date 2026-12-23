import type { SpaceTreeNode } from "@/components/spaces/SpaceTree";
import { DayMonth } from "@/components/LocalTime";

export type SpaceRow = { node: SpaceTreeNode; inside: number };

export function topRows(nodes: readonly SpaceTreeNode[]): SpaceRow[] {
  const kids = new Map<string, SpaceTreeNode[]>();
  for (const n of nodes) if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  const size = (id: string): number => (kids.get(id) ?? []).reduce((sum, c) => sum + 1 + size(c.id), 0);
  return nodes.filter((n) => n.parentId === null).map((node) => ({ node, inside: size(node.id) }));
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const list = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : (parts[0] ?? ""));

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
