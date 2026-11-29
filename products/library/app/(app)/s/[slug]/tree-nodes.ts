import { formatRelativeTime } from "@codefox/shared/format";
import { isFolder } from "@/lib/pages/folder";
import type { SpaceTreeRow } from "@/lib/pages/overview";
import { pageGlyph } from "@/components/kinds";
import type { SpaceTreeNode } from "@/components/spaces/SpaceTree";

/**
 * Each row as a page list draws it (a space's, or a page's own list of what is inside it): its glyph
 * (`isFolder`, with the rows below it; a template's own mark), and when it (or, for a folder, anything in it) last
 * changed. An empty version (a folder an import made, a page just started) is not a change worth
 * naming, as home counts it, so a folder changed when anything in it did. A row with nothing written
 * anywhere in it (a folder whose pages and files all went to the trash, a page just started) shows
 * its own newest version's time rather than nothing.
 */
export function treeNodes(rows: SpaceTreeRow[]): SpaceTreeNode[] {
  const kids = new Map<string, SpaceTreeRow[]>();
  for (const r of rows) if (r.parentId) kids.set(r.parentId, [...(kids.get(r.parentId) ?? []), r]);
  const latest = new Map<string, Date | null>();
  const folder = (r: SpaceTreeRow) => isFolder({ ...r, holdsPages: kids.has(r.id) });
  const changed = (r: SpaceTreeRow): Date | null => {
    if (latest.has(r.id)) return latest.get(r.id)!;
    let at = r.empty ? null : r.changedAt;
    latest.set(r.id, at);
    for (const k of kids.get(r.id) ?? []) {
      const c = changed(k);
      if (c && (!at || c > at)) at = c;
    }
    latest.set(r.id, at);
    return at;
  };
  return rows.map((r) => {
    const at = changed(r) ?? r.changedAt;
    return {
      id: r.id,
      parentId: r.parentId,
      title: r.title,
      glyph: pageGlyph({ kind: r.kind, fileName: r.fileName, folder: folder(r) }),
      template: r.templateScope,
      changed: at ? `changed ${formatRelativeTime(at)}` : null,
      changedAt: at ? at.toISOString() : null,
    };
  });
}
