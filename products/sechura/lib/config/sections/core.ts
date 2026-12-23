import { z } from "zod/v3";
import { FIELD_TYPES } from "@/lib/core/fields/registry";
import type { FieldTypeKey } from "@/lib/core/types";
import { WIDGET_KINDS, type WidgetKind } from "@/lib/dashboards/types";
import {
  CardLayoutSchema, FieldOptionsSchema, FieldValidationSchema, PresetSchema, TypeSettingsSchema, ViewDefinitionSchema, ViewKindSchema, VisibilitySchema,
} from "@/lib/changesets/ops";
import { CATEGORY_KEYS, TEMPLATE_COLOURS, TEMPLATE_ICONS } from "@/lib/templates/look";
import { BOARD_COLOURS, BOARD_ICONS } from "@/lib/ui/board-look";
import { ENTITY_KEY_RE, NAMESPACE_RE, PLAIN_KEY_RE } from "../keys";
import type { WorkspaceSection } from "../workspace-file";

/**
 * Things are named by key and people by email; never by id, and never a secret.
 * An absent property takes its default, except the few that are then not managed (`position`, `colour`,
 * `owner`, a board's `card`, an automation's `boards` and `preset`, an SLA policy's `rank`, a document
 * template's `css` and `page`). A list that is present is complete: an import archives what it doesn't
 * name. An absent list says nothing.
 */

const entityKey = z.string().regex(ENTITY_KEY_RE, "invalid_key");
const plainKey = z.string().regex(PLAIN_KEY_RE, "invalid_key");
const name = z.string().trim().min(1).max(200);
const json = z.unknown();
const archived = z.literal(true).optional();
/** A Postgres `integer`. */
const position = z.number().int().min(-2_147_483_648).max(2_147_483_647).optional();
/** A person by email, an agent by key. */
const principal = z.string().min(1).max(320);
const fieldTypeKey = z.enum(FIELD_TYPES as [FieldTypeKey, ...FieldTypeKey[]]);

const uniqueKeys = <T extends { key: string }>(item: z.ZodType<T>, what: string) => z.array(item).superRefine((list, ctx) => {
  const seen = new Set<string>();
  list.forEach((x, i) => {
    if (seen.has(x.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, "key"], message: `${what} "${x.key}" appears twice.` });
    seen.add(x.key);
  });
});

/** Choices have no key; a label names one. */
const choice = z.object({ label: z.string().trim().min(1).max(200), colour: z.string().min(1).max(32).optional(), archived }).strict();
const fieldOptions = FieldOptionsSchema.extend({ choices: z.array(choice).max(500).optional() }).strict();

const stage = z.object({
  key: plainKey, label: name, colour: z.string().min(1).max(32).optional(),
  category: z.enum(["open", "waiting", "done", "cancelled"]), position, entryRule: json.optional(), archived,
}).strict();

const field = z.object({
  key: plainKey, name, type: fieldTypeKey,
  description: z.string().trim().max(500).nullable().optional(),
  required: z.boolean().optional(), unique: z.boolean().optional(), locked: z.boolean().optional(), position,
  default: json.optional(), validation: FieldValidationSchema.nullable().optional(), options: fieldOptions.optional(),
  stages: uniqueKeys(stage, "Stage").optional(), archived,
}).strict();

export const TypeEntry = z.object({
  key: entityKey, name, numberPrefix: z.string().regex(/^[A-Z][A-Z0-9]{0,7}$/), allowedParents: z.array(entityKey).max(20).optional(),
  /** Absent: the defaults. */
  settings: TypeSettingsSchema.optional(),
  fields: uniqueKeys(field, "Field").optional(), archived,
}).strict();

const view = z.object({ key: plainKey, name, kind: ViewKindSchema, definition: ViewDefinitionSchema, position, archived }).strict();
const member = z.object({ principal, preset: PresetSchema }).strict();

export const BoardEntry = z.object({
  key: entityKey, name, objectType: entityKey, visibility: VisibilitySchema, editPreset: PresetSchema,
  owner: principal.optional(), description: z.string().trim().max(2000).nullable().optional(),
  /** The item card's layout; absent, the file doesn't manage it (null: the default card). */
  card: CardLayoutSchema.nullable().optional(),
  members: z.array(member).superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((m, i) => {
      if (seen.has(m.principal.toLowerCase())) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, "principal"], message: `${m.principal} is listed twice.` });
      seen.add(m.principal.toLowerCase());
    });
  }).optional(),
  views: uniqueKeys(view, "View").optional(),
  /** Absent: not managed. */
  look: z.object({ colour: z.enum(BOARD_COLOURS).optional(), icon: z.enum(BOARD_ICONS).optional() }).strict().nullable().optional(),
  folder: plainKey.nullable().optional(),
  position: position.nullable(),
  /** Its scheduling (lib/core/schedule/settings.ts). Absent: not managed; null: the default. */
  schedule: z.object({
    auto: z.boolean().optional(), start: plainKey.optional(), end: plainKey.nullable().optional(), dependency: plainKey.optional(),
    calendar: entityKey.optional(), pin: plainKey.optional(),
  }).strict().nullable().optional(),
  archived,
}).strict();

export const AutomationEntry = z.object({
  key: entityKey, name, objectType: entityKey, boards: z.array(entityKey).min(1).max(50).optional(), preset: PresetSchema.optional(),
  definition: json, archived,
}).strict();
export const ApprovalPolicyEntry = z.object({ key: entityKey, name, objectType: entityKey, definition: json, archived }).strict();
export const CalendarEntry = z.object({ key: entityKey, name, isDefault: z.boolean().optional(), definition: json, archived }).strict();
export const SlaPolicyEntry = z.object({ key: entityKey, name, objectType: entityKey, rank: z.number().int().min(0).max(10_000).optional(), definition: json, archived }).strict();
export const RecurrenceRuleEntry = z.object({ key: entityKey, definition: json, archived }).strict();
export const DocumentTemplateEntry = z.object({
  key: entityKey, name, objectType: entityKey, body: z.string().min(1).max(204_800), css: z.string().max(65_536).optional(),
  page: z.record(z.string(), z.unknown()).optional(), archived,
}).strict();
export const EmailTemplateEntry = z.object({ key: entityKey, name, subject: z.string().min(1).max(500), body: z.string().min(1).max(20_000), archived }).strict();
const widget = z.object({
  kind: z.enum(WIDGET_KINDS as unknown as [WidgetKind, ...WidgetKind[]]), title: name, definition: json,
}).strict();
export const DashboardEntry = z.object({ key: entityKey, name, owner: principal.optional(), widgets: z.array(widget).max(50), archived }).strict();

/**
 * Only a template file carries it. None of it is configuration, so an install or an upgrade never diffs
 * it.
 */
export const TemplateMeta = z.object({
  key: z.string().regex(NAMESPACE_RE, "invalid_key"), name, version: z.string().trim().min(1).max(40),
  description: z.string().trim().max(2000).optional(),
  summary: z.string().trim().max(160).optional(),
  category: z.enum(CATEGORY_KEYS).optional(),
  icon: z.enum(TEMPLATE_ICONS).optional(),
  colour: z.enum(TEMPLATE_COLOURS).optional(),
  /**
   * True keeps the currencies the template's money columns name. Otherwise they count in the installing
   * workspace's default currency.
   */
  keepCurrency: z.boolean().optional(),
}).strict();

export type TypeEntryT = z.infer<typeof TypeEntry>;
export type FieldEntryT = z.infer<typeof field>;
export type BoardEntryT = z.infer<typeof BoardEntry>;
export type ViewEntryT = z.infer<typeof view>;
export type AutomationEntryT = z.infer<typeof AutomationEntry>;
export type ApprovalPolicyEntryT = z.infer<typeof ApprovalPolicyEntry>;
export type CalendarEntryT = z.infer<typeof CalendarEntry>;
export type SlaPolicyEntryT = z.infer<typeof SlaPolicyEntry>;
export type RecurrenceRuleEntryT = z.infer<typeof RecurrenceRuleEntry>;
export type DocumentTemplateEntryT = z.infer<typeof DocumentTemplateEntry>;
export type EmailTemplateEntryT = z.infer<typeof EmailTemplateEntry>;
export type DashboardEntryT = z.infer<typeof DashboardEntry>;
export type TemplateMetaT = z.infer<typeof TemplateMeta>;

const OWNER = "MT (lib/config)";
export const CORE_SECTIONS: readonly WorkspaceSection[] = [
  { key: "template", owner: OWNER, schema: TemplateMeta },
  { key: "types", owner: OWNER, schema: uniqueKeys(TypeEntry, "Type") },
  { key: "boards", owner: OWNER, schema: uniqueKeys(BoardEntry, "Board") },
  { key: "calendars", owner: OWNER, schema: uniqueKeys(CalendarEntry, "Calendar") },
  { key: "approvalPolicies", owner: OWNER, schema: uniqueKeys(ApprovalPolicyEntry, "Approval policy") },
  { key: "slaPolicies", owner: OWNER, schema: uniqueKeys(SlaPolicyEntry, "SLA policy") },
  { key: "documentTemplates", owner: OWNER, schema: uniqueKeys(DocumentTemplateEntry, "Document template") },
  { key: "emailTemplates", owner: OWNER, schema: uniqueKeys(EmailTemplateEntry, "Email template") },
  { key: "recurrenceRules", owner: OWNER, schema: uniqueKeys(RecurrenceRuleEntry, "Recurrence rule") },
  { key: "automations", owner: OWNER, schema: uniqueKeys(AutomationEntry, "Automation") },
  { key: "dashboards", owner: OWNER, schema: uniqueKeys(DashboardEntry, "Dashboard") },
];

/** The parsed core of a file, as the rest of lib/config reads it. */
export interface CoreFile {
  template?: TemplateMetaT;
  types?: TypeEntryT[];
  boards?: BoardEntryT[];
  calendars?: CalendarEntryT[];
  approvalPolicies?: ApprovalPolicyEntryT[];
  slaPolicies?: SlaPolicyEntryT[];
  documentTemplates?: DocumentTemplateEntryT[];
  emailTemplates?: EmailTemplateEntryT[];
  recurrenceRules?: RecurrenceRuleEntryT[];
  automations?: AutomationEntryT[];
  dashboards?: DashboardEntryT[];
}
