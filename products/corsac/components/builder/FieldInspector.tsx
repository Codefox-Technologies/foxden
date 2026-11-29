"use client";

import type { FieldPatch, FieldRow, FieldType } from "@/lib/documents/fields";
import type { RecipientRow } from "@/lib/documents/recipients";
import { isChoiceType, MAX_FIELD_OPTIONS, MAX_OPTION_CHARS } from "@/lib/documents/field-types";
import { Card, Select } from "@/packages/brand/react/controls";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Field } from "@/packages/brand/react/Form";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import styles from "./builder.module.css";
import { TYPE_LABELS } from "./FieldPalette";

/**
 * The selected field's properties, at the top of the Signers pane. Text
 * inputs commit on blur; the reassignment and toggles commit at once.
 * Required and Delete sit on the field itself (its toolbar on the page).
 * Read-only + prefill value are template-only (sender-set defaults the
 * signer can't change).
 */
export default function FieldInspector({
  field,
  signers,
  isTemplate,
  onPatch,
}: {
  field: FieldRow | null;
  signers: RecipientRow[];
  isTemplate: boolean;
  onPatch: (patch: FieldPatch) => void;
}) {
  // Nothing selected, nothing to say: the card is absent rather than a
  // heading over a sentence explaining its own emptiness.
  if (!field) return null;

  return (
    // Remount per field so defaultValue inputs track the selection.
    <Card key={field.id}>
      <CardHeader
        title={`${TYPE_LABELS[field.type as FieldType] ?? field.type} field`}
        subtitle={`Page ${field.page} · x ${field.x.toFixed(2)} y ${field.y.toFixed(2)} · ${field.w.toFixed(2)} × ${field.h.toFixed(2)}`}
      />
      <CardBody size="sm" className={styles.form}>
        <Field label="Assigned to">
          <Select value={field.recipientId} onChange={(e) => onPatch({ recipientId: e.target.value })}>
            {signers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Label" optional>
          <Input
            defaultValue={field.label ?? ""}
            placeholder="Shown to the signer"
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v !== (field.label ?? "")) onPatch({ label: v || null });
            }}
          />
        </Field>

        {isChoiceType(field.type) && (
          <Field
            label="Options, one per line"
            hint={`1 to ${MAX_FIELD_OPTIONS} options, each up to ${MAX_OPTION_CHARS} characters, no repeats.`}
          >
            <Textarea
              rows={Math.min(8, Math.max(3, (field.options?.length ?? 0) + 1))}
              defaultValue={(field.options ?? []).join("\n")}
              onBlur={(e) => {
                const next = e.target.value
                  .split("\n")
                  .map((o) => o.trim())
                  .filter(Boolean);
                if (next.join("\n") !== (field.options ?? []).join("\n")) onPatch({ options: next });
              }}
            />
          </Field>
        )}

        {isTemplate && (field.type === "text" || field.type === "checkbox") && (
          <>
            <Checkbox
              label="Read-only (sender-filled)"
              checked={field.readOnly}
              onCheckedChange={(readOnly) =>
                // The service requires a prefill value on read-only fields —
                // seed one so the toggle can't dead-end; the sender edits it.
                onPatch(
                  readOnly
                    ? {
                        readOnly,
                        required: false,
                        value: field.value || (field.type === "checkbox" ? "checked" : "Prefilled"),
                      }
                    : { readOnly, value: null },
                )
              }
            />
            {field.readOnly && field.type === "text" && (
              <Field label="Prefilled value">
                <Input
                  defaultValue={field.value ?? ""}
                  onBlur={(e) => {
                    const v = e.target.value;
                    if (v !== (field.value ?? "")) onPatch({ value: v });
                  }}
                />
              </Field>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
