"use client";

import { FIELD_TYPES, type FieldType } from "@/lib/documents/field-types";
import { PaletteItem } from "@/packages/brand/react/Builder";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";

export const TYPE_LABELS: Record<FieldType, string> = {
  signature: "Signature",
  initials: "Initials",
  date: "Date",
  name: "Name",
  email: "Email",
  text: "Text",
  checkbox: "Checkbox",
  dropdown: "Dropdown",
  radio: "Radio group",
};

/** One glyph per type: the palette, the signer cards' field chips. */
export const TYPE_ICONS: Record<FieldType, IconName> = {
  signature: "signature",
  initials: "pen-line",
  date: "calendar",
  name: "user-round",
  email: "at-sign",
  text: "text-cursor-input",
  checkbox: "square-check",
  dropdown: "chevron-down",
  radio: "circle-dot",
};

/**
 * The field types. The armed one (pressed, in the builder's ink) is what a
 * click on the page places; dragging one onto the page places it where it lands.
 */
export default function FieldPalette({
  selected,
  onSelect,
  hasSigner,
}: {
  selected: FieldType;
  onSelect: (t: FieldType) => void;
  hasSigner: boolean;
}) {
  return (
    <>
      {FIELD_TYPES.map((t) => (
        <PaletteItem
          key={t}
          label={TYPE_LABELS[t]}
          icon={<Icon name={TYPE_ICONS[t]} />}
          aria-pressed={selected === t}
          onInsert={() => onSelect(t)}
          onDragStart={() => onSelect(t)}
        />
      ))}
      {/* Until a signer exists nothing on this page does anything: state the
          prerequisite where the controls are, as something to do. */}
      {hasSigner ? (
        <p className="fx-hint">Pick a signer, then click where the field goes on the page.</p>
      ) : (
        <Alert tone="warning" size="sm" live="off">
          Add a signer first: a field has to belong to someone.
        </Alert>
      )}
    </>
  );
}
