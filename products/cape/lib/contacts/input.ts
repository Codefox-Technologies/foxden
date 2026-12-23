import { z } from "zod/v3";

/** Client-safe: the numbers are read on the server (`numbers.ts`). */
export const NUMBER_LABELS = ["Mobile", "Work", "Home", "Other"] as const;
export type NumberLabel = typeof NUMBER_LABELS[number];

const text = (max: number, what: string) => z.string().trim().max(max, `${what} is at most ${max} characters.`);

export const numberInput = z.object({
  number: z.string().trim().min(1, "Type a number.").max(40).describe("The phone number as typed: with its country code, or as a number in the centre's home country."),
  label: z.enum(NUMBER_LABELS).optional().describe("What kind of number it is: Mobile (the default), Work, Home or Other."),
}).strict();

export const contactFields = {
  name: text(120, "The name").min(1, "Type a name.").describe("The person's name, as agents should see it."),
  numbers: z.array(numberInput).min(1, "Add at least one number.").max(10, "A contact has at most 10 numbers.")
    .describe("The person's numbers, first is the main one. Saving replaces the whole list."),
  company: text(120, "The company").nullable().optional().describe("Where the person works, if anyone knows."),
  email: z.union([z.literal(""), z.string().trim().max(200).email("That isn’t an email address.")]).nullable().optional().describe("Their email address."),
  notes: text(2000, "The notes").nullable().optional().describe("Anything a colleague should know before calling."),
};

export const createInput = z.object({
  ...contactFields,
  clientId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional()
    .describe("Which client the person is a customer of (cli_…). Needed only when the centre has more than one client; list_contacts returns them."),
}).strict();
export type CreateInput = z.infer<typeof createInput>;

export const updateInput = z.object({
  name: contactFields.name.optional(),
  numbers: contactFields.numbers.optional(),
  company: contactFields.company,
  email: contactFields.email,
  notes: contactFields.notes,
}).strict();
export type UpdateInput = z.infer<typeof updateInput>;

export const blank = (v: string | null | undefined) => v?.trim() ? v.trim() : null;

export const searchInput = z.object({
  query: z.string().max(100).optional().describe("Only contacts whose name or company contains this, or with a number containing these digits (three or more), or this number as typed."),
  page: z.number().int().min(1).max(10_000).optional().describe("Which page of 50, by name (default 1)."),
  archived: z.boolean().optional().describe("True for the archived contacts instead of the live ones."),
}).strict();

export const lookupInput = z.object({
  numbers: z.array(z.string().trim().min(1).max(40)).min(1).max(200)
    .describe("Up to 200 phone numbers, as written on any page (\"+27 82 555 0137\") or typed in the centre's home country."),
  clientId: z.string().regex(/^[A-Za-z0-9_]{1,64}$/).optional().describe("Only this client's contacts (cli_…); any client's when left out."),
}).strict();
