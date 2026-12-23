import type { ReactNode } from "react";
import { GLYPH_LABEL, type PageGlyph } from "@/components/kinds";
import { ArtifactIcon, DocIcon, FolderIcon, ImageIcon, PageIcon, PdfIcon, WordIcon } from "@/components/icons";
import { TemplateIcon } from "@/components/templates/TemplateIcon";
import type { TemplateScope } from "@/lib/db/schema";

const ICON: Readonly<Record<PageGlyph, ReactNode>> = {
  doc: <DocIcon />,
  folder: <FolderIcon />,
  pdf: <PdfIcon />,
  word: <WordIcon />,
  image: <ImageIcon />,
  file: <PageIcon />,
  artifact: <ArtifactIcon />,
};

const TEMPLATE_LABEL: Readonly<Record<TemplateScope, string>> = { space: "Template", organisation: "Organisation template" };

/** Named for a screen reader unless it is a plain doc. It sits beside the page's link, never in it. */
export function pageGlyphLabel(glyph: PageGlyph, template: TemplateScope | null = null): string | undefined {
  return (template ? TEMPLATE_LABEL[template] : GLYPH_LABEL[glyph]) || undefined;
}

/** `named` false draws it unnamed, for a tile that carries the name itself (pageGlyphLabel), so it is read once. */
export function PageGlyphIcon({ glyph, template = null, named = true }: { glyph: PageGlyph; template?: TemplateScope | null; named?: boolean }) {
  const label = named ? pageGlyphLabel(glyph, template) : undefined;
  return (
    <span className="lib-glyph" data-glyph={template ? "template" : glyph} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      {template ? <TemplateIcon /> : ICON[glyph]}
    </span>
  );
}
