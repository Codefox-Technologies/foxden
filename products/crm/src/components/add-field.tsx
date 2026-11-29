"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { ActionForm } from "@/components/action-form";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { Field, Input, Select, Textarea, Th } from "@/components/ui";
import { createCustomFieldAction } from "@/app/(crm)/settings/customize/actions";
import { CUSTOM_FIELD_TYPES, LINK_TARGETS, LISTED, type CustomEntity } from "@/modules/custom-fields/values";

/**
 * The one "add a field" form (Corwin), wherever an admin adds one:
 * Settings → Customize, a list's "+" column and a record's Fields card (Corwin,
 * configurability where people work). A new field is a column on its
 * list from the start, as in Twenty; the box takes it off.
 */
export function AddFieldButton({
  entity,
  noun,
  label = "Add field",
  variant = "secondary",
  className,
}: {
  entity: CustomEntity;
  /** The record type in the instance's word: "leads". */
  noun: string;
  label?: string;
  variant?: "secondary" | "link" | "icon";
  className?: string;
}) {
  const t = useTranslations("settings.customize");
  const listed = LISTED[entity];
  return (
    <Popup
      size="sm"
      variant={variant}
      className={className}
      icon={<Plus className="size-3.5" aria-hidden />}
      label={variant === "icon" ? undefined : label}
      ariaLabel={variant === "icon" ? label : undefined}
      title="Add a field"
      description={`A field every one of your ${noun} carries, after the built-in ones.`}
    >
      <ActionForm action={createCustomFieldAction.bind(null, entity)} closeDialogOnSuccess messageAt="end" className="space-y-4">
        <Field label="Label">
          <Input name="label" required maxLength={60} placeholder="Budget band" data-autofocus />
        </Field>
        <Field label="Type">
          <Select name="type" required defaultValue="text">
            {CUSTOM_FIELD_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`types.${type}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Options" hint="For a dropdown or a multi-select: one option per line. More can be added later.">
          <Textarea name="options" rows={4} placeholder={"Under 10k\n10k to 50k\nOver 50k"} />
        </Field>
        <Field label="Links to" hint="For a link to a record: the kind of record it points at. It never changes.">
          <Select name="target" defaultValue="company">
            {LINK_TARGETS.map((target) => (
              <option key={target} value={target}>
                {t(`linkTargets.${target}`)}
              </option>
            ))}
          </Select>
        </Field>
        {listed ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="inList" defaultChecked className="size-4 accent-[var(--fx-accent-fill)]" />
            {t(`inList.${entity}`)}
          </label>
        ) : null}
        <ModalFooter label="Add field" />
      </ActionForm>
    </Popup>
  );
}

/** The admin's "+" at the end of a list's header row (Corwin): a field added right there becomes a column at once. */
export function AddFieldTh({ entity, noun }: { entity: CustomEntity; noun: string }) {
  return (
    <Th className="w-12 !px-2 text-center" data-add-field="">
      <AddFieldButton entity={entity} noun={noun} variant="icon" label="Add a field" />
    </Th>
  );
}
