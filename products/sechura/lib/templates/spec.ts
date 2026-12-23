import { z } from "zod/v4";
import type { AiOutput } from "@/lib/ai/contract";
import { BOARD_COLOURS } from "@/lib/ui/board-look";
import { CATEGORY_KEYS } from "./look";

/** Client-safe: the guided start's screen reads these. */

export const SPEC_FIELD_TYPES = [
  "text", "long_text", "number", "currency", "percent", "date", "date_range", "datetime", "person", "people",
  "select", "tags", "checkbox", "email", "phone", "url", "rating", "file",
] as const;
export const SPEC_VIEWS = ["kanban", "calendar", "timeline", "chart", "gallery", "form"] as const;
export const SPEC_COLOURS = ["grey", ...BOARD_COLOURS] as const;
export type SpecView = (typeof SPEC_VIEWS)[number];

const label = z.string().trim().min(1).max(60);
const choice = z.object({ label, colour: z.enum(SPEC_COLOURS).nullable() });

export const TemplateSpecSchema = z.object({
  /** The board's name: "Van servicing". */
  name: z.string().trim().min(1).max(80),
  /** What one record is, singular: "Service". */
  record: z.string().trim().min(1).max(40),
  description: z.string().trim().max(400),
  category: z.enum(CATEGORY_KEYS),
  stages: z.array(z.object({ label, colour: z.enum(SPEC_COLOURS).nullable(), done: z.boolean() })).min(2).max(10),
  fields: z.array(z.object({ name: label, type: z.enum(SPEC_FIELD_TYPES), choices: z.array(choice).max(12) })).max(16),
  /** "stage", a select field's name, or null for one list. */
  groupBy: z.string().max(60).nullable(),
  views: z.array(z.enum(SPEC_VIEWS)).max(6),
  /** Values by field name, dates as whole days from today ("-3", "12"). */
  samples: z.array(z.object({
    title: z.string().trim().min(1).max(200),
    stage: z.string().max(60).nullable(),
    values: z.array(z.object({ field: label, value: z.string().max(400) })).max(16),
  })).max(20),
});
export type TemplateSpec = z.infer<typeof TemplateSpecSchema>;

export const TEMPLATE_DRAFT_OUTPUT: AiOutput<TemplateSpec> = { name: "template_draft", schema: TemplateSpecSchema };


/** Each with a default. */
export const GuidedAnswersSchema = z.object({
  name: z.string().trim().min(1).max(80),
  record: z.string().trim().min(1).max(40),
  category: z.enum(CATEGORY_KEYS),
  stages: z.array(z.string().trim().min(1).max(60)).min(2).max(10),
  /** By id (GUIDED_COLUMNS), and any of the person's own. */
  columns: z.array(z.string().max(40)).max(16),
  custom: z.array(z.object({ name: label, type: z.enum(SPEC_FIELD_TYPES) })).max(8),
  views: z.array(z.enum(SPEC_VIEWS)).max(4),
  groupBy: z.enum(["stage", "priority", "none"]),
});
export type GuidedAnswers = z.infer<typeof GuidedAnswersSchema>;

/** In the order they appear on the board. */
export const GUIDED_COLUMNS: Array<{ id: string; name: string; type: (typeof SPEC_FIELD_TYPES)[number]; choices?: string[] }> = [
  { id: "owner", name: "Owner", type: "person" },
  { id: "due", name: "Due date", type: "date" },
  { id: "dates", name: "Dates", type: "date_range" },
  { id: "priority", name: "Priority", type: "select", choices: ["High", "Medium", "Low"] },
  { id: "amount", name: "Amount", type: "currency" },
  { id: "quantity", name: "Quantity", type: "number" },
  { id: "rating", name: "Rating", type: "rating" },
  { id: "done", name: "Done", type: "checkbox" },
  { id: "email", name: "Email", type: "email" },
  { id: "phone", name: "Phone", type: "phone" },
  { id: "link", name: "Link", type: "url" },
  { id: "files", name: "Files", type: "file" },
  { id: "notes", name: "Notes", type: "long_text" },
];
