import { z } from "zod/v3";

/**
 * The version print (`./fingerprint.ts`) is taken over exactly this. What may be saved but not started (a field with
 * no fallback) is `definitionProblems`'. Client-safe.
 */

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface SendWindow {
  days: Weekday[];
  from: string;
  to: string;
}

export type VariantKey = "a" | "b" | "c";

export interface EmailVariant {
  key: "b" | "c";
  /** A new thread only; null for the main's. */
  subject: string | null;
  body: string;
}

/** `after_days`: business days after the previous step (0 to 30; the first step's is 0). */
export interface EmailStep {
  id: string;
  kind: "email";
  after_days: number;
  /** `new` starts a thread (it needs a subject); `same` answers in the first email's thread. */
  thread: "new" | "same";
  subject: string | null;
  /** Plain text with merge fields (`{{first_name|there}}`). */
  body: string;
  variants?: EmailVariant[];
}

export interface CallStep {
  id: string;
  kind: "call";
  after_days: number;
  note: string;
}

export interface LinkedinStep {
  id: string;
  kind: "linkedin";
  after_days: number;
  /** `message` opens only once the member records that they are connected. */
  action: "connect" | "message";
  text: string;
  due_within_days: number;
}

export interface WhatsappStep {
  id: string;
  kind: "whatsapp";
  after_days: number;
  template: { name: string; language: string };
  variables: Record<string, string>;
}

export interface TaskStep {
  id: string;
  kind: "task";
  after_days: number;
  words: string;
  due_within_days: number;
}

export type SequenceStep = EmailStep | CallStep | LinkedinStep | WhatsappStep | TaskStep;
export type SequenceStepKind = SequenceStep["kind"];

export interface SequenceDefinition {
  version: 1;
  /** A person keeps the one they started with. */
  mailbox_ids: string[];
  /** Null: the workspace's window. */
  window: SendWindow | null;
  /** Both off by default, for deliverability. */
  tracking: { opens: boolean; clicks: boolean };
  steps: SequenceStep[];
}

export const SEQUENCE_LIMITS = {
  name: 120,
  description: 500,
  steps: 12,
  mailboxes: 10,
  subject: 120,
  body: 2000,
  afterDays: 30,
  /** LinkedIn's own limit. */
  connect: 300,
  message: 1900,
  versions: 2,
  note: 1000,
  task: 500,
  dueWithin: 30,
  variables: 20,
  line: 300,
  /** Over this, a first email reads as a newsletter (advice). */
  firstEmailWords: 120,
  dailyNew: { min: 1, max: 200, default: 25 },
} as const;

/** `{{field}}`, or with a fallback, `{{field|words}}`. */
export const MERGE_FIELDS = ["first_name", "last_name", "company", "title", "reason", "line", "sender_first_name", "sender_name", "booking_link", "source_line"] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];
/**
 * The fields a person may have no value for, each written with a fallback. A step with no line for them waits for
 * one.
 */
export const NEEDS_FALLBACK: ReadonlySet<string> = new Set<MergeField>(["first_name", "last_name", "company", "title", "booking_link"]);

const STEP_ID = /^stp_[a-z0-9]{12}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function newStepId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `stp_${Array.from(bytes, (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("")}`;
}

const text = (what: string, max: number, limit: string) => z.string({ invalid_type_error: `give ${what} as text` }).max(max, limit);
const days = z
  .number({ invalid_type_error: "give the business days as a number" })
  .int("give the business days as a whole number")
  .min(0, "a step waits 0 or more business days")
  .max(SEQUENCE_LIMITS.afterDays, `a step waits at most ${SEQUENCE_LIMITS.afterDays} business days after the one before`);
const dueWithin = z
  .number({ invalid_type_error: "give the days it is due within as a number" })
  .int("give the days it is due within as a whole number")
  .min(1, "it is due within 1 day or more")
  .max(SEQUENCE_LIMITS.dueWithin, `it is due within at most ${SEQUENCE_LIMITS.dueWithin} days`);
const stepId = z.string().regex(STEP_ID, "a step's id is stp_ and twelve letters and digits: leave it out for a new step").optional();
const subject = text("the subject", SEQUENCE_LIMITS.subject, `a subject is at most ${SEQUENCE_LIMITS.subject} characters`).nullable().default(null);
const body = text("the email", SEQUENCE_LIMITS.body, `an email is at most ${SEQUENCE_LIMITS.body.toLocaleString("en-GB")} characters`);

const stepSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({
      id: stepId,
      kind: z.literal("email"),
      after_days: days.default(0),
      thread: z.enum(["new", "same"], { errorMap: () => ({ message: "an email starts a new thread or answers in the same one" }) }).default("new"),
      subject,
      body,
      variants: z
        .array(z.object({ key: z.enum(["b", "c"], { errorMap: () => ({ message: "a version to try is b or c" }) }), subject, body }))
        .max(SEQUENCE_LIMITS.versions, "an email has at most two versions to try besides its main one")
        .default([]),
    }),
    z.object({ id: stepId, kind: z.literal("call"), after_days: days.default(0), note: text("the caller's note", SEQUENCE_LIMITS.note, `a caller's note is at most ${SEQUENCE_LIMITS.note.toLocaleString("en-GB")} characters`).default("") }),
    z.object({
      id: stepId,
      kind: z.literal("linkedin"),
      after_days: days.default(0),
      action: z.enum(["connect", "message"], { errorMap: () => ({ message: "a LinkedIn step is a connection request or a message" }) }).default("connect"),
      text: text("the note", SEQUENCE_LIMITS.message, `a LinkedIn message is at most ${SEQUENCE_LIMITS.message.toLocaleString("en-GB")} characters`).default(""),
      due_within_days: dueWithin.default(3),
    }),
    z.object({
      id: stepId,
      kind: z.literal("whatsapp"),
      after_days: days.default(0),
      template: z.object({ name: z.string().trim().min(1, "name the template").max(512), language: z.string().trim().min(2, "give the template's language").max(16) }),
      variables: z
        .record(z.string().max(1000, "a template's value is at most 1,000 characters"))
        .refine((v) => Object.keys(v).length <= SEQUENCE_LIMITS.variables, `a template takes at most ${SEQUENCE_LIMITS.variables} values`)
        .default({}),
    }),
    z.object({
      id: stepId,
      kind: z.literal("task"),
      after_days: days.default(0),
      words: text("the task", SEQUENCE_LIMITS.task, `a task is at most ${SEQUENCE_LIMITS.task} characters`).trim().min(1, "say what the task is"),
      due_within_days: dueWithin.default(2),
    }),
  ],
  { errorMap: () => ({ message: "a step is an email, a call, a LinkedIn step, a WhatsApp message or a task" }) },
);

const definitionSchema = z.object({
  version: z.literal(1).default(1),
  mailbox_ids: z.array(z.string().trim().min(1).max(64)).max(SEQUENCE_LIMITS.mailboxes, `a sequence sends from at most ${SEQUENCE_LIMITS.mailboxes} mailboxes`).default([]),
  window: z
    .object({
      days: z.array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])).min(1, "the window needs at least one day"),
      from: z.string().regex(HHMM, "give a time as HH:MM, such as 08:00"),
      to: z.string().regex(HHMM, "give a time as HH:MM, such as 17:30"),
    })
    .refine((w) => w.from < w.to, "the window ends after it starts")
    .nullable()
    .default(null),
  tracking: z.object({ opens: z.boolean().default(false), clicks: z.boolean().default(false) }).default({}),
  steps: z.array(z.unknown()).min(1, "a sequence has at least one step").max(SEQUENCE_LIMITS.steps, `a sequence has at most ${SEQUENCE_LIMITS.steps} steps: take one out`),
});

function sentence(path: ReadonlyArray<string | number>, message: string): string {
  const place = path[0] === "steps" && typeof path[1] === "number" ? `Step ${path[1] + 1}: ` : "";
  const m = message.replace(/\.$/, "");
  return place ? `${place}${m}.` : `${m[0]!.toUpperCase()}${m.slice(1)}.`;
}

/** Defaults filled in, a new id for each step without one. */
export function readDefinition(raw: unknown): { definition: SequenceDefinition } | { error: string } {
  const parsed = definitionSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { error: sentence(issue.path, issue.message) };
  }
  const ids = new Set<string>();
  const steps: SequenceStep[] = [];
  for (const [i, rawStep] of parsed.data.steps.entries()) {
    const read = stepSchema.safeParse(rawStep);
    if (!read.success) {
      const issue = read.error.issues[0]!;
      return { error: sentence(["steps", i, ...issue.path], issue.message) };
    }
    const s = read.data;
    if (s.id && ids.has(s.id)) return { error: sentence(["steps", i], `its id ${s.id} is another step's: leave the id out for a new step`) };
    const id = s.id ?? newStepId();
    ids.add(id);
    if (i === 0 && s.after_days !== 0) return { error: sentence(["steps", 0], "the first step goes on Day 1, so it waits 0 days") };
    if (s.kind === "email") {
      const keys = s.variants.map((v) => v.key);
      if (new Set(keys).size !== keys.length) return { error: sentence(["steps", i], "each version to try is b or c, once") };
      const variants = s.variants.map((v) => ({ key: v.key, subject: s.thread === "new" ? v.subject : null, body: v.body }));
      steps.push({ id, kind: "email", after_days: s.after_days, thread: s.thread, subject: s.thread === "new" ? s.subject : null, body: s.body, ...(variants.length ? { variants } : {}) });
    } else if (s.kind === "linkedin") {
      if (s.action === "connect" && s.text.length > SEQUENCE_LIMITS.connect) {
        return { error: sentence(["steps", i], `a connection note is at most ${SEQUENCE_LIMITS.connect} characters (LinkedIn's own limit)`) };
      }
      steps.push({ id, kind: "linkedin", after_days: s.after_days, action: s.action, text: s.text, due_within_days: s.due_within_days });
    } else if (s.kind === "call") steps.push({ id, kind: "call", after_days: s.after_days, note: s.note });
    else if (s.kind === "whatsapp") steps.push({ id, kind: "whatsapp", after_days: s.after_days, template: s.template, variables: s.variables });
    else steps.push({ id, kind: "task", after_days: s.after_days, words: s.words, due_within_days: s.due_within_days });
  }
  const first = steps[0]!;
  if (first.kind !== "email" && first.kind !== "linkedin") return { error: "The first step is an email or a LinkedIn step: a call, a WhatsApp message or a task comes after one." };
  const d = parsed.data;
  return { definition: { version: 1, mailbox_ids: [...new Set(d.mailbox_ids)], window: d.window, tracking: { opens: d.tracking.opens, clicks: d.tracking.clicks }, steps } };
}

export function stepDays(def: Pick<SequenceDefinition, "steps">): number[] {
  let day = 1;
  return def.steps.map((s, i) => (day += i === 0 ? 0 : s.after_days));
}

export function mergeFieldsIn(text: string): Array<{ field: string; fallback: string | null }> {
  return [...text.matchAll(/\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/gi)].map((m) => ({ field: m[1]!.toLowerCase(), fallback: m[2] === undefined ? null : m[2].trim() || null }));
}

export interface DefinitionProblem {
  stepId: string | null;
  block: boolean;
  sentence: string;
}
