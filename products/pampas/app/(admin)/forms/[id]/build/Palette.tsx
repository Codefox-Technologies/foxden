"use client";

import type { LucideIcon } from "lucide-react";
import {
  AlignLeft,
  BetweenHorizontalEnd,
  CalendarDays,
  Gauge,
  Grid3X3,
  Hash,
  Image as ImageIcon,
  Link as LinkIcon,
  List,
  ListChecks,
  ListOrdered,
  Mail,
  MapPin,
  MessageSquareText,
  PenTool,
  Phone,
  Star,
  ToggleLeft,
  Type,
  Upload,
} from "lucide-react";
import { FIELD_TYPES, type FieldType, type FormDefinition } from "@codefoxai/pampas-core";
import { PaletteItem } from "@/packages/brand/react/Builder";
import { SubHead } from "@/packages/brand/react/Card";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Kbd } from "@/packages/brand/react/Kbd";
import { insertField } from "@/lib/builder/commands";
import type { Command, Selection } from "@/lib/builder/types";

export const FIELD_ICONS: Record<FieldType, LucideIcon> = {
  short_text: Type,
  long_text: AlignLeft,
  email: Mail,
  phone: Phone,
  url: LinkIcon,
  number: Hash,
  select: List,
  multi_select: ListChecks,
  yes_no: ToggleLeft,
  picture_choice: ImageIcon,
  date: CalendarDays,
  rating: Star,
  opinion_scale: Gauge,
  ranking: ListOrdered,
  matrix: Grid3X3,
  address: MapPin,
  signature: PenTool,
  file_upload: Upload,
  statement: MessageSquareText,
  section: BetweenHorizontalEnd,
};

export const FIELD_NAMES: Record<FieldType, string> = {
  short_text: "Short text",
  long_text: "Long text",
  email: "Email",
  phone: "Phone",
  url: "URL",
  number: "Number",
  select: "Select",
  multi_select: "Multi select",
  yes_no: "Yes / no",
  picture_choice: "Picture choice",
  date: "Date",
  rating: "Rating",
  opinion_scale: "Opinion scale",
  ranking: "Ranking",
  matrix: "Matrix",
  address: "Address",
  signature: "Signature",
  file_upload: "File upload",
  statement: "Statement",
  section: "Section",
};

/**
 * Twenty types in one flat grid is twenty options at a single decision point,
 * which is five times what anyone holds at once. The runs below are the order
 * FIELD_TYPES already declares, cut where the kind of answer changes; the
 * exhaustiveness check keeps a new field type from quietly going missing.
 */
export const FIELD_GROUPS: readonly { name: string; types: readonly FieldType[] }[] = [
  { name: "Text", types: ["short_text", "long_text", "email", "phone", "url", "number"] },
  { name: "Choice", types: ["select", "multi_select", "yes_no", "picture_choice", "ranking"] },
  { name: "Scale", types: ["rating", "opinion_scale", "matrix"] },
  { name: "Date and address", types: ["date", "address"] },
  { name: "Upload", types: ["file_upload", "signature"] },
  { name: "Layout", types: ["statement", "section"] },
];

const GROUPED_TYPES = new Set(FIELD_GROUPS.flatMap((group) => group.types));
const UNGROUPED: FieldType[] = FIELD_TYPES.filter((type) => !GROUPED_TYPES.has(type));
if (UNGROUPED.length > 0) {
  throw new Error(`Field types missing from the palette: ${UNGROUPED.join(", ")}`);
}

/** What a palette item carries when dragged onto the canvas: its field type. */
export const FIELD_DRAG_TYPE = "application/x-pampas-field";

export function newId(): string {
  return crypto.randomUUID().slice(0, 8);
}

export function targetPageId(definition: FormDefinition, selection: Selection): string {
  if (selection.kind === "page") return selection.pageId;
  if (selection.kind === "field") {
    return definition.fields.find((field) => field.id === selection.fieldId)?.pageId
      ?? definition.pages[0].id;
  }
  return definition.pages[0].id;
}

export function Palette({
  definition,
  selection,
  dispatch,
  select,
}: {
  definition: FormDefinition;
  selection: Selection;
  dispatch: (command: Command | null) => void;
  select: (selection: Selection) => void;
}) {
  function addField(type: FieldType) {
    const pageId = targetPageId(definition, selection);
    const index = definition.fields.filter((field) => field.pageId === pageId).length;
    const fieldId = newId();
    dispatch(insertField(type, pageId, index, fieldId));
    select({ kind: "field", fieldId });
  }

  return (
    <section aria-label="Add a field" className="flex flex-col gap-2">
      {/* the shortcut is only real if it is discoverable from the slow path */}
      <SectionHead
        as="h2"
        title="Add a field"
        aside={<><Kbd>/</Kbd> to search</>}
      />
      {FIELD_GROUPS.map((group) => (
        <div key={group.name} className="flex flex-col gap-1.5">
          <SubHead>{group.name}</SubHead>
          {group.types.map((type) => {
            const Icon = FIELD_ICONS[type];
            const name = FIELD_NAMES[type];
            return (
              <PaletteItem
                key={type}
                size="sm"
                label={name}
                hint={`Add ${name} field`}
                aria-label={`Add ${name} field`}
                icon={<Icon />}
                onInsert={() => addField(type)}
                onDragStart={(event) => event.dataTransfer.setData(FIELD_DRAG_TYPE, type)}
              />
            );
          })}
        </div>
      ))}
    </section>
  );
}
