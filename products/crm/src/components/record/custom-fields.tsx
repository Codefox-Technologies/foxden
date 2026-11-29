import Link from "next/link";
import { db } from "@/db/client";
import { InlineEdit } from "@/components/inline-edit";
import { Badge, NoValue, OptionLabel } from "@/components/ui";
import { externalHref, domainOf } from "@/lib/utils";
import { activeCustomFields, linkedFrom, relationNames } from "@/modules/custom-fields/service";
import { customValueInput, customValueShown, type CustomEntity, type CustomField, type RelationNames } from "@/modules/custom-fields/values";
import { setCustomFieldValueAction } from "@/app/(crm)/custom-field-actions";
import { MoneyPicker, MultiSelectPicker, RelationPicker } from "./custom-field-inputs";
import { Fact, Facts, RecordCard } from "./parts";
import type { ReactNode } from "react";
import { getSettings } from "@/modules/settings/registry";
import { OBJECTS } from "@/modules/data-model/catalog";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { renameRecords } from "@/modules/leads/noun";
import { renameCustomFieldAction, setFieldHiddenAction, updateCustomFieldAction } from "@/app/(crm)/settings/customize/actions";
import { AddFieldButton } from "@/components/add-field";
import { FieldMenu } from "./field-menu";
import { CellEdit, type CellBox } from "@/components/cell-edit";

/**
 * One custom value as people read it (Corwin): a dropdown's option in its
 * colour, a multi-select's as chips, a link that opens, yes or no, an amount
 * with its currency, the linked record by name (Corwin). The one display
 * of a value for every field type; lists and the CSV take the same words from
 * `customValueShown`. `names` are a relation's records (`relationNames`).
 */
function CustomFieldValue({ field, value, names }: { field: CustomField; value: unknown; names?: RelationNames }) {
  const text = customValueShown(field, value, names);
  if (text === null) return null;
  const option = (v: string) => field.options.find((o) => o.value === v);
  switch (field.type) {
    case "relation": {
      const href = names?.get(String(value))?.href;
      return href ? (
        <Link href={href} className="text-accent-700 hover:underline">
          {text}
        </Link>
      ) : (
        text
      );
    }
    case "money":
      return <span className="tabular-nums">{text}</span>;
    case "select":
      return <OptionLabel label={text} tone={option(String(value))?.tone} />;
    case "multiselect":
      return (
        <span className="inline-flex flex-wrap justify-end gap-1">
          {(Array.isArray(value) ? value : []).map((v) => (
            <Badge key={String(v)} tone={option(String(v))?.tone ?? "neutral"}>
              {customValueShown(field, [v])}
            </Badge>
          ))}
        </span>
      );
    case "url": {
      const href = externalHref(text);
      return href ? (
        <a href={href} target="_blank" rel="noreferrer" className="text-accent-700 hover:underline">
          {domainOf(href)}
        </a>
      ) : (
        text
      );
    }
    case "email":
      return (
        <a href={`mailto:${text}`} className="text-accent-700 hover:underline">
          {text}
        </a>
      );
    case "textarea":
      return <span className="whitespace-pre-wrap">{text}</span>;
    default:
      return text;
  }
}

/** The input box each type edits in: the browser's own date, number, URL, email and phone boxes, a dropdown, several lines for long text. A multi-select has its ticks instead. */
function inputFor(field: CustomField, value: unknown) {
  switch (field.type) {
    case "checkbox":
      return { options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] };
    case "select":
      // An archived option the record still holds stays pickable, so a save never drops it.
      return { options: field.options.filter((o) => !o.archived || o.value === value).map((o) => ({ value: o.value, label: o.label })) };
    case "textarea":
      return { multiline: true };
    case "date":
      return { inputType: "date" as const };
    case "number":
      return { inputType: "number" as const };
    case "url":
      return { inputType: "url" as const };
    case "email":
      return { inputType: "email" as const };
    case "phone":
      return { inputType: "tel" as const, copyable: true };
    default:
      return {};
  }
}

/**
 * The same box in a list cell (Corwin): none where a cell is too small
 * for it (several lines, ticks), so those cells only read. Money and a
 * relation take the record page's popovers (Corwin).
 */
export function cellInputFor(field: CustomField): CellBox | null {
  if (field.type === "multiselect" || field.type === "textarea") return null;
  if (field.type === "money") return { money: field.currencies ?? [] };
  if (field.type === "relation") return { relation: field.target ?? "company" };
  const { options, inputType }: CellBox = inputFor(field, undefined);
  return { options, inputType };
}

const PLURAL: Record<CustomEntity, string> = {
  lead: "leads",
  contact: "contacts",
  company: "companies",
  deal: "deals",
  partner: "partners",
  partner_lead: "partnership leads",
};
/** Where Settings → Customize keeps a record type's fields: partners have no page there, so their ⋯ has no Settings link (PART-09). */
const CUSTOMIZE: Partial<Record<CustomEntity, string>> = {
  lead: "/settings/customize/leads",
  contact: "/settings/customize/contacts",
  company: "/settings/customize/companies",
  deal: "/settings/customize/deals",
};

/** One built-in field on the Fields card: its catalogue key (on `object`, else the card's), the value, and how it saves. */
interface BuiltinFieldRow {
  key: string;
  /** The record type whose catalogue names it: a lead's page shows its person's job title. */
  object?: CustomEntity;
  value: string | null | undefined;
  /** What read mode shows instead of the text: a chip, a link. */
  display?: ReactNode;
  /** The existing inline save (patchLeadFieldAction and the like), bound to the record; absent is read-only. */
  action?: (value: string) => Promise<{ error?: string } | void>;
  /** A dropdown's choices. */
  options?: { value: string; label: string }[];
  /** An admin's "Edit list…" for those choices, beside the value (PLAT-15). */
  editList?: ReactNode;
}

/** The box a built-in field edits in, from its catalogue type. */
function builtinInput(type: string) {
  switch (type) {
    case "textarea":
      return { multiline: true };
    case "date":
      return { inputType: "date" as const };
    case "url":
      return { inputType: "url" as const };
    case "email":
      return { inputType: "email" as const };
    case "phone":
      return { inputType: "tel" as const, copyable: true };
    default:
      return {};
  }
}

/** A built-in value as read mode shows it, when the page gave nothing better. */
function builtinDisplay(type: string, text: string, options?: { value: string; label: string }[]): ReactNode {
  if (options) return options.find((o) => o.value === text)?.label ?? text;
  if (type === "url") {
    const href = externalHref(text);
    // The site's name, not the whole address: a LinkedIn profile URL ran out of the card.
    return href ? <a href={href} target="_blank" rel="noreferrer" title={href} className="text-accent-700 hover:underline">{domainOf(href).split("/")[0]} ↗</a> : text;
  }
  if (type === "email") return <a href={`mailto:${text}`} className="text-accent-700 hover:underline">{text}</a>;
  return text;
}

/** A line of the card: the name, the value, and an admin's ⋯ that appears on hover. */
function FieldLine({ label, menu, children }: { label: string; menu?: ReactNode; children: ReactNode }) {
  return (
    <div className="group/field relative flex items-baseline justify-between gap-4 py-2.5" data-field-line="">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right text-sm font-medium break-words">{children}</dd>
      {menu}
    </div>
  );
}

/**
 * A record's Fields (Corwin: "a lead with no custom fields shows no
 * field card at all"; Twenty shows every field on the record): the built-in
 * fields the page hands over, each edited in place through its existing save,
 * then the team's own (Corwin), each saved through `setCustomValues`.
 * On every record, with or without fields of the team's own. A hidden field
 * (`hidden_fields`) stays off. An admin adds a field at the foot and has a ⋯
 * on each: rename and move the team's own, hide any that may be hidden, or
 * open it in Settings → Customize.
 */
export async function FieldsCard({
  entity,
  recordId,
  values,
  builtin = [],
  admin = false,
}: {
  entity: CustomEntity;
  recordId: string;
  values: Record<string, unknown> | null | undefined;
  builtin?: BuiltinFieldRow[];
  admin?: boolean;
}) {
  const [fields, settings, linked] = await Promise.all([activeCustomFields(db, entity), getSettings(db), linkedFrom(db, entity, recordId)]);
  const held = values ?? {};
  const names = await relationNames(db, fields, [held]);
  const save = (key: string) => setCustomFieldValueAction.bind(null, entity, recordId, key);
  const settingsHref = CUSTOMIZE[entity];
  const rows = builtin.flatMap((row) => {
    const object = row.object ?? entity;
    const meta = OBJECTS[object].fields.find((f) => f.key === row.key);
    return meta && fieldShown(settings.hiddenFields, object, row.key) ? [{ ...row, object, meta }] : [];
  });
  return (
    <RecordCard title="Fields" id="custom-fields">
      {/* Nothing left once the header and the other cards show their own (Corwin): one line, not an empty box. */}
      {rows.length + fields.length + linked.length === 0 ? (
        <p className="px-5 py-3 text-sm text-muted-foreground">No other fields.</p>
      ) : (
      <Facts>
        {rows.map(({ key, object, meta, value, display, action, options, editList }) => {
          const label = renameRecords(meta.label, settings);
          const shown = value ? (display ?? builtinDisplay(meta.type, value, options)) : null;
          return (
            <FieldLine
              key={`${object}.${key}`}
              label={label}
              menu={
                admin ? (
                  <FieldMenu
                    label={label}
                    settings={CUSTOMIZE[object]}
                    hide={
                      meta.hideable
                        ? {
                            run: setFieldHiddenAction.bind(null, object, key, true),
                            message: "It leaves the record pages, the forms and its list column for the whole team. The values are kept, and Settings brings it back.",
                          }
                        : undefined
                    }
                  />
                ) : undefined
              }
            >
              {action ? (
                <InlineEdit value={value ?? ""} label={label} action={action} display={shown ?? undefined} options={options} {...builtinInput(meta.type)} />
              ) : (
                shown ?? <span className="font-normal text-muted-foreground">Not set</span>
              )}
              {/* Left-aligned, so its dialog does not take the value's right alignment. */}
              {editList ? <span className="ml-2 text-left">{editList}</span> : null}
            </FieldLine>
          );
        })}
        {fields.map((field, i) => (
          <FieldLine
            key={field.key}
            label={field.label}
            menu={
              admin ? (
                <FieldMenu
                  label={field.label}
                  settings={settingsHref}
                  rename={renameCustomFieldAction.bind(null, entity, field.key)}
                  // Up goes after the one two above (or first); down after the next one, as in Settings.
                  up={i > 0 ? updateCustomFieldAction.bind(null, entity, field.key, { after: i >= 2 ? fields[i - 2]!.key : null }) : undefined}
                  down={i < fields.length - 1 ? updateCustomFieldAction.bind(null, entity, field.key, { after: fields[i + 1]!.key }) : undefined}
                  hide={{
                    run: updateCustomFieldAction.bind(null, entity, field.key, { archived: true }),
                    message: "It is archived: it leaves every page, list, export and report. The values stay on the records, and Settings restores it.",
                  }}
                />
              ) : undefined
            }
          >
            {field.type === "money" ? (
              <MoneyPicker
                label={field.label}
                currencies={field.currencies ?? []}
                value={customValueInput(field, held[field.key])}
                display={customValueShown(field, held[field.key]) === null ? null : <CustomFieldValue field={field} value={held[field.key]} />}
                onSave={save(field.key)}
              />
            ) : field.type === "relation" ? (
              <RelationPicker
                label={field.label}
                target={field.target ?? "company"}
                value={names.has(String(held[field.key])) ? { id: String(held[field.key]), name: names.get(String(held[field.key]))!.name } : null}
                display={names.has(String(held[field.key])) ? <CustomFieldValue field={field} value={held[field.key]} names={names} /> : null}
                onSave={save(field.key)}
              />
            ) : field.type === "multiselect" ? (
              // Its options as ticks in a popover, saved when it closes (Corwin).
              <MultiSelectPicker
                label={field.label}
                options={field.options}
                value={Array.isArray(held[field.key]) ? (held[field.key] as unknown[]).map(String) : []}
                onSave={setCustomFieldValueAction.bind(null, entity, recordId, field.key)}
              />
            ) : (
              <InlineEdit
                value={customValueInput(field, held[field.key])}
                label={field.label}
                action={setCustomFieldValueAction.bind(null, entity, recordId, field.key)}
                display={<CustomFieldValue field={field} value={held[field.key]} />}
                {...inputFor(field, held[field.key])}
              />
            )}
          </FieldLine>
        ))}
        {/* The records whose own fields link here (Corwin), by the field that links them. */}
        {linked.map(({ field, records }) => (
          <Fact key={`${field.entity}.${field.key}`} label={`Linked from: ${field.label}`}>
            <span className="inline-flex flex-wrap justify-end gap-x-2">
              {records.map((r) => (
                <Link key={r.id} href={r.href} className="text-accent-700 hover:underline">
                  {r.name}
                </Link>
              ))}
            </span>
          </Fact>
        ))}
      </Facts>
      )}
      {admin ? (
        <div className="border-t border-border/60 px-5 py-2.5">
          <AddFieldButton entity={entity} noun={PLURAL[entity]} variant="link" label="Add field" />
        </div>
      ) : null}
    </RecordCard>
  );
}

/**
 * An admin's own field in a list cell, edited where it sits when its box fits
 * a cell (Corwin). A relation and money read as on the record page (the
 * linked record's name as a link, the amount with its currency;).
 */
export function CustomCell({ field, values, recordId, names }: { field: CustomField; values: Record<string, unknown>; recordId: string; names?: RelationNames }) {
  const value = values[field.key];
  const box = cellInputFor(field);
  const rich = customValueShown(field, value, names) === null ? <NoValue /> : <CustomFieldValue field={field} value={value} names={names} />;
  if (!box) return rich;
  return (
    <CellEdit {...box} value={customValueInput(field, value)} label={field.label} action={setCustomFieldValueAction.bind(null, field.entity, recordId, field.key)}>
      {/* Inside the cell's button only words, never a link. */}
      <span className="block truncate">{box.money || box.relation ? rich : (customValueShown(field, value, names) ?? <NoValue />)}</span>
    </CellEdit>
  );
}
