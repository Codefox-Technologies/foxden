"use client";

import { PaletteItem, PaletteTiles } from "@/packages/brand/react/Builder";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { PAGE_BLOCK_KINDS, type PageBlockType } from "@/lib/pages/document";
import { PAGE_DRAG_TYPE } from "./page-state";

export const PAGE_BLOCK_ICONS: Record<PageBlockType, IconName> = {
  hero: "layout-template",
  heading: "heading-1",
  text: "text",
  image: "image",
  button: "mouse-pointer-click",
  form: "user-plus",
  guide: "book-open",
  columns: "columns-3",
  quote: "text-quote",
  testimonials: "messages-square",
  pampas_form: "file-text",
  booking: "calendar-clock",
  divider: "minus",
  spacer: "chevrons-up-down",
  personalise: "user-check",
  menu: "menu",
  languages: "globe",
};

export function PagePalette({ where, onInsert, kinds = PAGE_BLOCK_KINDS }: { where: string; onInsert: (type: PageBlockType) => void; kinds?: ReadonlyArray<{ type: PageBlockType; label: string; about: string }> }) {
  return (
    <div className="growth-palette">
      <p className="growth-muted growth-palette-where" aria-live="polite">
        {where}
      </p>
      <PaletteTiles label="Add a block">
        {kinds.map((kind) => (
          <PaletteItem
            key={kind.type}
            variant="tile"
            label={kind.label}
            hint={kind.about}
            icon={<Icon name={PAGE_BLOCK_ICONS[kind.type]} />}
            onInsert={() => onInsert(kind.type)}
            onDragStart={(event) => {
              event.dataTransfer.setData(PAGE_DRAG_TYPE, kind.type);
            }}
          />
        ))}
      </PaletteTiles>
    </div>
  );
}
