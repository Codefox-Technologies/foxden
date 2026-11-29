import { RowActions, type RowAction } from "@brand/react/RowActions";
import { AddFieldButton } from "@/components/add-field";
import { InlineEdit } from "@/components/inline-edit";
import { OptionListEditor } from "@/components/option-list-editor";
import { Popup } from "@/components/popup";
import { OptionLabel, Table, Td, Th } from "@/components/ui";
import { hasOptions, LISTED, type CustomEntity, type CustomField } from "@/modules/custom-fields/values";
import { SettingsSection } from "../../components";
import type { ListedField } from "@/modules/data-model/service";
import { RequiredControl, type RuleStage } from "./required-control";
import {
  createCustomOptionAction,
  renameCustomFieldAction,
  updateCustomFieldAction,
  updateCustomOptionAction,
} from "../actions";

/**
 * Customize → a record type → its own fields (Corwin, Twenty lets an
 * admin add fields of many types at runtime): add one, rename it in place,
 * move it, put it on the list, give a dropdown its options, archive and
 * restore. The key under each never changes: records, reports and agents use
 * it. Archived fields leave every page, list, CSV and report and keep their
 * values until restored. Members read the same rows with nothing to change.
 *
 * Every control is a server action into `modules/custom-fields/service.ts`,
 * the service `create_custom_field` and `update_custom_field` call too.
 */
export function CustomFieldsView({
  entity,
  noun,
  fields,
  admin,
  stages,
  rules,
  t,
}: {
  entity: CustomEntity;
  /** The record type in the instance's word: "leads". */
  noun: string;
  fields: readonly CustomField[];
  admin: boolean;
  /** The stages a rule can start at, and each field's rule by key (Corwin). */
  stages: readonly RuleStage[];
  rules: ReadonlyMap<string, ListedField["required"]>;
  t: (key: string) => string;
}) {
  const active = fields.filter((f) => !f.archived);
  const archived = fields.filter((f) => f.archived);
  const listed = LISTED[entity];
  const add = admin ? <AddFieldButton entity={entity} noun={noun} /> : undefined;

  const actionsFor = (field: CustomField, i: number): RowAction[] => {
    const change = (patch: Parameters<typeof updateCustomFieldAction>[2]) => updateCustomFieldAction.bind(null, entity, field.key, patch);
    if (field.archived) return [{ label: "Restore", run: change({ archived: false }) }];
    return [
      // Up puts it after the one two above (or first); down after the next one.
      { label: "Move up", hidden: i === 0, run: change({ after: i >= 2 ? active[i - 2]!.key : null }) },
      { label: "Move down", hidden: i === active.length - 1, run: change({ after: active[i + 1]?.key ?? null }) },
      { label: field.inList ? "Take off the list" : "Show on the list", hidden: !listed, run: change({ inList: !field.inList }) },
      {
        label: "Archive",
        tone: "danger",
        run: change({ archived: true }),
        confirm: {
          title: `Archive ${field.label}?`,
          message: "It leaves every page, list, export and report. The values stay on the records, and Restore brings them back.",
          confirmLabel: "Archive",
        },
      },
    ];
  };

  const row = (field: CustomField, i: number) => (
    <tr key={field.key}>
      <Td className="fx-cell-primary">
        <span className="font-medium text-foreground">
          {admin && !field.archived ? (
            <InlineEdit value={field.label} label="field label" action={renameCustomFieldAction.bind(null, entity, field.key)} />
          ) : (
            field.label
          )}
        </span>
        {hasOptions(field.type) ? (
          <span className="mt-1 flex flex-wrap items-center gap-1">
            {field.options.filter((o) => !o.archived).map((o) => (
              <span key={o.value} className="text-xs">
                <OptionLabel label={o.label} tone={o.tone ?? "neutral"} />
              </span>
            ))}
            {admin && !field.archived ? (
              <Popup variant="link" label="Options" title={`${field.label}: options`} description="What the dropdown offers, in this order. Archiving an option keeps it on the records that hold it." dialogSize="lg">
                <OptionListEditor
                  mode="options"
                  label={`${field.label} options`}
                  rows={field.options.map((o) => ({ value: o.value, label: o.label, tone: o.tone ?? "neutral", archived: o.archived }))}
                  actions={{
                    create: createCustomOptionAction.bind(null, entity, field.key),
                    update: updateCustomOptionAction.bind(null, entity, field.key),
                  }}
                  editable
                />
              </Popup>
            ) : null}
          </span>
        ) : null}
      </Td>
      <Td data-label={t("type")} className="text-xs text-muted-foreground">
        {field.target ? t(`linkTo.${field.target}`) : t(`types.${field.type}`)}
      </Td>
      <Td data-label={t("key")}>
        <code className="font-mono text-xs">{field.key}</code>
      </Td>
      <Td data-label="On the list" className="text-xs text-muted-foreground">{field.archived ? "Archived" : field.inList ? "Shown" : "No"}</Td>
      <Td data-label="Required" className="text-xs text-muted-foreground">
        <RequiredControl object={entity} field={{ ...field, required: rules.get(field.key) }} stages={stages} admin={admin} hidden={field.archived} />
      </Td>
      {admin ? (
        <Td className="w-12 text-right">
          <RowActions label={`Actions for ${field.label}`} actions={actionsFor(field, i)} />
        </Td>
      ) : null}
    </tr>
  );

  return (
    <SettingsSection
      title="Your fields"
      description={`Fields your team added to ${noun}: shown on each record page, in reports, in the CSV export and to agents (MCP list_fields).`}
      actions={add}
      flush
    >
      {fields.length === 0 ? (
        <p className="px-5 py-4 text-sm text-muted-foreground">
          {admin ? "No fields of your own yet. Add one with Add field." : "No fields of your own yet. A manager adds them here."}
        </p>
      ) : (
        <Table className="fx-table-stack table-fixed">
          <thead>
            <tr>
              <Th>{t("field")}</Th>
              <Th className="w-[14%]">{t("type")}</Th>
              <Th className="w-[18%]">{t("key")}</Th>
              <Th className="w-[12%]">On the list</Th>
              <Th className="w-[20%]">Required</Th>
              {admin ? <Th className="w-12"><span className="sr-only">Actions</span></Th> : null}
            </tr>
          </thead>
          <tbody>
            {active.map(row)}
            {archived.map(row)}
          </tbody>
        </Table>
      )}
    </SettingsSection>
  );
}
