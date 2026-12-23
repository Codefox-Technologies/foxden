import { z } from "zod/v3";
import { LIMITS } from "./limits";

export const FIELD_TYPES = [
  "short_text", "long_text", "email", "phone", "url", "number", "select", "multi_select", "yes_no",
  "picture_choice", "date", "rating", "opinion_scale", "ranking", "matrix", "address", "signature",
  "file_upload", "statement", "section",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const CHOICE_TYPES: readonly FieldType[] = ["select", "multi_select", "picture_choice", "ranking"];
export const NUMERIC_TYPES: readonly FieldType[] = ["number", "rating", "opinion_scale"];
export const TEXT_TYPES: readonly FieldType[] = ["short_text", "long_text", "email", "phone", "url"];

const copy = z.string().max(LIMITS.copyChars);
const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const key = z.string().min(1).max(64).regex(/^[a-z][a-z0-9_]*$/, "key must be a lowercase slug");

export const OptionSchema = z.object({ id, label: copy, imageUrl: z.string().optional() });
export type Option = z.infer<typeof OptionSchema>;

export const ValidationSchema = z.object({
  minLength: z.number().int().min(0).optional(),
  maxLength: z.number().int().min(1).max(LIMITS.longTextChars).optional(),
  regex: z.string().max(LIMITS.regexChars).optional(),
  min: z.number().optional(), max: z.number().optional(),
  minDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), maxDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  minSelections: z.number().int().min(0).optional(), maxSelections: z.number().int().min(1).optional(),
  accept: z.array(z.string()).optional(), maxFiles: z.number().int().min(1).max(20).optional(), maxFileBytes: z.number().int().min(1).optional(),
  maxImageDimension: z.number().int().min(256).max(8192).optional(),
  // yes_no: only a Yes passes, for an agreement a No must not submit past (the answer is still required to be given).
  mustBeYes: z.boolean().optional(),
  message: copy.optional(),
}).strict();

export const FieldSchema = z.object({
  id, key, type: z.enum(FIELD_TYPES), label: copy, hint: copy.optional(), placeholder: copy.optional(),
  defaultValue: z.unknown().optional(), pageId: id, required: z.boolean().default(false),
  prefillable: z.boolean().default(false), hiddenByDefault: z.boolean().default(false),
  autocomplete: z.string().max(64).optional(), inputmode: z.string().max(32).optional(),
  validation: ValidationSchema.default({}),
  options: z.array(OptionSchema).max(LIMITS.optionsPerField).optional(),
  allowOther: z.boolean().default(false), randomize: z.boolean().default(false),
  rows: z.array(OptionSchema).max(LIMITS.optionsPerField).optional(),      // matrix
  columns: z.array(OptionSchema).max(LIMITS.optionsPerField).optional(),   // matrix
  multiple: z.boolean().default(false),                                     // matrix: multi-select per row
  scale: z.object({ min: z.number().int(), max: z.number().int(), minLabel: copy.optional(), maxLabel: copy.optional() }).optional(), // rating / opinion_scale
  layout: z.object({ dropdown: z.boolean().optional(), splitImageUrl: z.string().optional() }).default({}),
}).strict();
export type Field = z.infer<typeof FieldSchema>;

export const PageSchema = z.object({ id, title: copy.optional(), coverImage: z.string().optional() }).strict();
export type Page = z.infer<typeof PageSchema>;

export const OPERATORS = ["is", "is_not", "contains", "not_contains", "starts_with", "is_empty", "is_not_empty", "gt", "gte", "lt", "lte", "before", "after", "includes", "includes_any", "includes_all"] as const;
export type Operator = (typeof OPERATORS)[number];

export const ConditionSchema = z.object({
  source: z.string().regex(/^(field:[A-Za-z0-9_-]+|variable:[a-z][a-z0-9_]*|hidden:[a-z][a-z0-9_]*)$/),
  operator: z.enum(OPERATORS),
  value: z.unknown().optional(),
}).strict();
export type Condition = z.infer<typeof ConditionSchema>;

export type ConditionGroup = { all: Array<Condition | ConditionGroup> } | { any: Array<Condition | ConditionGroup> };
export const ConditionGroupSchema: z.ZodType<ConditionGroup> = z.lazy(() => z.union([
  z.object({ all: z.array(z.union([ConditionSchema, ConditionGroupSchema])).min(1) }).strict(),
  z.object({ any: z.array(z.union([ConditionSchema, ConditionGroupSchema])).min(1) }).strict(),
]));

export const ActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("show"), fieldId: id }).strict(),
  z.object({ action: z.literal("hide"), fieldId: id }).strict(),
  z.object({ action: z.literal("require"), fieldId: id }).strict(),
  z.object({ action: z.literal("jump"), pageId: id }).strict(),
  z.object({ action: z.literal("calculate"), variable: key, op: z.enum(["set", "add", "subtract", "multiply", "divide"]),
    operand: z.union([z.object({ literal: z.union([z.number(), z.string()]) }).strict(), z.object({ field: id }).strict(), z.object({ variable: key }).strict()]) }).strict(),
]);
export type Action = z.infer<typeof ActionSchema>;

export const RuleSchema = z.object({ id, when: ConditionGroupSchema, then: z.array(ActionSchema).min(1) }).strict();
export type Rule = z.infer<typeof RuleSchema>;

export const VariableSchema = z.object({ name: key, type: z.enum(["number", "text"]), initial: z.union([z.number(), z.string()]) }).strict();
export type Variable = z.infer<typeof VariableSchema>;

export const ScreenSchema = z.object({
  title: copy.optional(), message: copy.optional(), coverImage: z.string().optional(), redirectUrl: z.string().optional(),
  redirectParams: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), key).optional(),
}).strict();
export type Screen = z.infer<typeof ScreenSchema>;

export const ThemeSchema = z.object({
  presetId: z.string().max(64).optional(),
  accent: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(), background: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  onAccent: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  text: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(), border: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional(),
  radius: z.number().min(0).max(32).optional(), density: z.enum(["compact", "regular", "relaxed"]).optional(),
  fontFamily: z.string().max(128).optional(), logo: z.string().optional(), backgroundImage: z.string().optional(),
  buttonStyle: z.enum(["solid", "outline"]).optional(),
  coverStyle: z.enum(["inset", "full"]).optional(),
  progressStyle: z.enum(["bar", "steps", "time", "none"]).optional(),
  customCss: z.string().max(LIMITS.customCssChars).default(""),
}).strict();
export type Theme = z.infer<typeof ThemeSchema>;

export const PortableSettingsSchema = z.object({
  closing: z.object({ responseLimit: z.number().int().min(1).optional(), closeAt: z.string().datetime().optional(), closedMessage: copy.optional() }).strict().default({}),
  editing: z.object({ enabled: z.boolean().default(false), windowDays: z.number().int().min(1).max(365).default(30) }).strict().default({}),
  privacy: z.object({ url: z.string().optional(), line: copy.optional() }).strict().default({}),
  captureUtm: z.boolean().default(true),
  locale: z.string().max(35).default("en"),
}).strict();
export type PortableSettings = z.infer<typeof PortableSettingsSchema>;

export const FormDefinitionSchema = z.object({
  schemaVersion: z.literal(1),
  pages: z.array(PageSchema).min(1),
  fields: z.array(FieldSchema).max(LIMITS.fields, { message: "too_many_fields" }),
  logic: z.array(RuleSchema).max(LIMITS.rules, { message: "too_many_rules" }).default([]),
  variables: z.array(VariableSchema).default([]),
  hiddenFields: z.array(key).default([]),
  screens: z.object({ welcome: ScreenSchema.optional(), thankYou: ScreenSchema }).strict(),
  layout: z.enum(["classic", "focus"]).default("classic"),
  theme: ThemeSchema.default({}),
  settings: PortableSettingsSchema.default({}),
});
export type FormDefinition = z.infer<typeof FormDefinitionSchema>;

export type AnswerValue = string | number | boolean | string[] | Record<string, string | string[]> | { e164: string; country: string } | null;
export type Answers = Record<string, AnswerValue>;
