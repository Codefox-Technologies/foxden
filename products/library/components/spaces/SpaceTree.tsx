import type { PageGlyph } from "@/components/kinds";
import type { TemplateScope } from "@/lib/db/schema";

/**
 * A page as a space's or a folder's list draws it (`treeNodes` makes them; PageTable.tsx draws them, ruling C).
 */

export interface SpaceTreeNode {
  id: string;
  parentId: string | null;
  title: string;
  glyph: PageGlyph;
  /** A template, and for whom: drawn with a template's mark in place of its kind's (0035, §7.2). */
  template: TemplateScope | null;
  /** "changed 2 months ago", made on the server so the page and its hydration agree. */
  changed: string | null;
  /** When, exactly (ISO), for the hover title, drawn in the reader's own time zone. */
  changedAt: string | null;
}
