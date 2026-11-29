import { LockKeyhole } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import type { ObjectKey } from "@/modules/data-model/catalog";
import type { ListedField } from "@/modules/data-model/service";
import { Table, Td, Th } from "@/components/ui";
import { SettingsSection } from "../../components";
import { setFieldHiddenAction } from "../actions";
import { RequiredControl, type RuleStage } from "./required-control";

/**
 * Customize → a record type → Fields: what the record holds, exactly as
 * `list_fields` tells an agent. Built-in rows are locked — nothing about them
 * changes — and say why where a person would guess wrong. An admin may hide
 * the ones a business does not use (Corwin): Hide/Show per row, and
 * members read which are hidden. And require the ones a record must hold
 * (Corwin): Required per row, always or from a stage on.
 *
 * `t` is the page's `settings.customize` translator, passed down rather than
 * fetched here so the view stays a plain component.
 */
export function FieldsView({
  object,
  fields,
  admin,
  stages,
  t,
}: {
  object: ObjectKey;
  fields: readonly ListedField[];
  admin: boolean;
  /** The stages a rule can start at (leads and opportunities). */
  stages: readonly RuleStage[];
  t: (key: string) => string;
}) {
  return (
    <SettingsSection title={t("views.fields")} description={t("fieldsIntro")} flush>
      <Table className="fx-table-stack table-fixed">
        <thead>
          <tr>
            <Th>{t("field")}</Th>
            <Th className="w-[13%]">{t("type")}</Th>
            <Th className="w-[24%]">{t("key")}</Th>
            <Th className="w-[14%]">On screen</Th>
            <Th className="w-[18%]">Required</Th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field.key}>
              <Td className="fx-cell-primary">
                <span className="flex items-center gap-1.5 font-medium text-foreground">
                  <LockKeyhole className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="sr-only">{t("builtIn")}: </span>
                  {field.label}
                </span>
                {field.note ? (
                  <span className="mt-0.5 block max-w-prose text-xs leading-snug text-muted-foreground">{field.note}</span>
                ) : null}
              </Td>
              <Td data-label={t("type")} className="text-xs text-muted-foreground">{t(`types.${field.type}`)}</Td>
              <Td data-label={t("key")}>
                <code className="font-mono text-xs">{field.key}</code>
              </Td>
              <Td data-label="On screen" className="text-xs text-muted-foreground">
                {!field.hideable ? (
                  "Always"
                ) : field.required ? (
                  // A required field cannot be hidden: make it optional first.
                  "Shown"
                ) : admin ? (
                  <form action={setFieldHiddenAction.bind(null, object, field.key, !field.hidden)} className="flex items-center gap-2 max-sm:inline-flex">
                    <span>{field.hidden ? "Hidden" : "Shown"}</span>
                    <button type="submit" className={buttonClass({ size: "sm" })} aria-label={`${field.hidden ? "Show" : "Hide"} ${field.label}`}>
                      {field.hidden ? "Show" : "Hide"}
                    </button>
                  </form>
                ) : field.hidden ? (
                  "Hidden"
                ) : (
                  "Shown"
                )}
              </Td>
              <Td data-label="Required" className="text-xs text-muted-foreground">
                {field.requirable ? <RequiredControl object={object} field={field} stages={stages} admin={admin} hidden={field.hidden} /> : "No"}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </SettingsSection>
  );
}
