import { z } from "zod/v3";
import { readRules, type RuleGroup } from "@/lib/audience/rules/tree";
import { checkTags } from "@/lib/audience/tags";
import { LIMITS as CONTACT_LIMITS } from "@/lib/audience/words";
import { checkDocument, LIMITS as DOC_LIMITS, type EmailDocument } from "@/lib/design/document";
import { isZone } from "@/lib/time/zones";
import { readActivityMatch, type ActivityMatch } from "@/lib/scoring/activity/match";

/**
 * The definition of a published version never changes. `readDefinition` is the one way in: what it cannot read is
 * refused with a sentence. No loops and no jumps, so every journey is finite by construction, and an enrolment's
 * place is a step id, kept for ever across versions. Every walker reads a step's lanes through `lanesOf`, so a kind
 * with lanes is one case there. Client-safe.
 */

export const JOURNEY_LIMITS = {
  dealStages: 20,
  callOutcomes: 20,
  name: 120,
  description: 500,
  label: 80,
  subject: 200,
  steps: 40,
  emails: 20,
  depth: 3,
  /** A split's path: its label, and its share in whole percent (the other path has the rest). */
  pathLabel: 40,
  share: { min: 1, max: 99 },
  actionTags: 10,
  actionTopics: 10,
  notifyMembers: 5,
  note: 300,
  taskTitle: 200,
  taskBody: 2000,
  taskDueDays: 30,
  webhookAttributes: 20,
  dailyLimit: { min: 1, max: 10_000, default: 500 },
  reentryDays: { min: 0, max: 3_650, default: 90 },
  goalDays: { min: 1, max: 365, default: 30 },
  quietDays: { min: 30, max: 730, default: 120 },
  minSent: { min: 1, max: 20, default: 3 },
  waitAmount: { min: 1, max: 365 },
  waitForDays: 90,
  linkPosition: 100,
  bytes: 20 * DOC_LIMITS.bytes + 100_000,
} as const;

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WAIT_UNITS = ["hours", "days", "weeks"] as const;
export type WaitUnit = (typeof WAIT_UNITS)[number];
export const WAIT_UNIT_HOURS: Record<WaitUnit, number> = { hours: 1, days: 24, weeks: 168 };

export type Condition =
  | { kind: "rules"; rules: RuleGroup }
  | { kind: "segment"; segment_id: string; frozen: FrozenSegment | null }
  | { kind: "email"; step_id: string | null; did: "opened" | "clicked" | "clicked_link"; link_position: number | null }
  | { kind: "activity"; match: ActivityMatch; since: "entered" | "step" | { days: number } };
export type RulesOrSegment = Extract<Condition, { kind: "rules" | "segment" }>;
export interface FrozenSegment {
  name: string;
  segment_kind: "dynamic" | "frozen";
  rules: RuleGroup | null;
  at: string;
}

export type Trigger =
  | { kind: "topic_joined"; topic_id: string | null; include_imports: boolean }
  | { kind: "form_signup"; form_id: string | null }
  | { kind: "matches"; condition: RulesOrSegment; at_start: "enter" | "skip" }
  | { kind: "quiet"; days: number; min_sent: number; time: string; at_start: "enter" | "skip" }
  | { kind: "date"; date: "added" | "joined_topic" | "attribute"; attribute_key: string | null; time: string }
  /** A deal in Fennec reaches one of these stages; its main contact, or everyone on it, enters. */
  | { kind: "deal_stage"; stage_ids: string[]; who: "main" | "everyone" }
  /** A live activity of theirs matches; a back-filled one never starts anything. */
  | { kind: "activity"; match: ActivityMatch }
  /** Their score crosses a threshold of the live rules, up or down, not by a rescore. */
  | { kind: "score"; score_key: string; threshold_id: string; direction: "up" | "down" }
  | { kind: "meeting_booked" }
  | { kind: "call_wrapped"; outcomes: string[] }
  | { kind: "release_signed" };
export type TriggerKind = Trigger["kind"];

export interface EmailStep {
  id: string;
  kind: "email";
  label: string;
  subject: string;
  document: EmailDocument;
  /** Its own sender, or null for the journey's. */
  sender_id: string | null;
  /** Goes even to people at the frequency cap (frozen into its carrier). Absent: it waits for them to fall under it. */
  past_cap?: true;
}
export interface WaitStep {
  id: string;
  kind: "wait";
  label: string;
  for: { amount: number; unit: WaitUnit } | null;
  until: { days: Weekday[]; time: string } | null;
}
export interface BranchStep {
  id: string;
  kind: "branch";
  label: string;
  condition: Condition;
  yes: Step[];
  no: Step[];
}
/**
 * A live activity after they reached the step, or their score reaching a threshold; then "Did it" (yes) or "Not
 * within" (no).
 */
export interface WaitForStep {
  id: string;
  kind: "wait_for";
  label: string;
  until: { kind: "activity"; match: ActivityMatch } | { kind: "score"; score_key: string; threshold_id: string };
  within: { amount: number; unit: WaitUnit };
  yes: Step[];
  no: Step[];
}
export interface SplitLane {
  key: "a" | "b";
  label: string;
  /** Whole percent, 1 to 99; the two add up to 100. */
  share: number;
  steps: Step[];
}
export interface SplitStep {
  id: string;
  kind: "split";
  label: string;
  lanes: [SplitLane, SplitLane];
}
export interface TagStep {
  id: string;
  kind: "tag";
  label: string;
  tags: string[];
  remove: boolean;
}
export interface TopicOffStep {
  id: string;
  kind: "topic_off";
  label: string;
  topic_ids: string[];
}
/**
 * Recorded with basis customer and this journey as its source; never anyone who left the topic or is on the
 * do-not-mail list.
 */
export interface TopicOnStep {
  id: string;
  kind: "topic_on";
  label: string;
  topic_ids: string[];
}
export type FieldSet = { to: "text"; value: string } | { to: "today" } | { to: "clear" };
/** Growth's own attributes, never a field Fennec owns. */
export interface FieldStep {
  id: string;
  kind: "field";
  label: string;
  attribute_key: string;
  set: FieldSet;
}
/** It names no contact. */
export interface NotifyStep {
  id: string;
  kind: "notify";
  label: string;
  member_ids: string[];
  note: string;
}
/** The contact's Growth id always goes beside these. */
export const SEND_PARTS = ["email", "name", "company", "tags", "fennec_id"] as const;
export type SendPart = (typeof SEND_PARTS)[number];
export interface WebhookStep {
  id: string;
  kind: "webhook";
  label: string;
  destination_id: string | null;
  send: SendPart[];
  attribute_keys: string[];
}
export type TaskAssign = { to: "deal_owner" } | { to: "member"; member_id: string | null };
export const TASK_FIELDS = ["first_name", "last_name", "email", "company", "journey"] as const;
export interface FennecTaskStep {
  id: string;
  kind: "fennec_task";
  label: string;
  title: string;
  body: string;
  due_business_days: number;
  assign: TaskAssign;
}
/** The frequency cap neither counts nor waits on it. */
export interface OutreachStep {
  id: string;
  kind: "outreach";
  label: string;
  sequence_id: string | null;
  /** Empty: the trigger's words. */
  reason: string;
}
export interface EndStep {
  id: string;
  kind: "end";
  label: string;
}
export type Step = EmailStep | WaitStep | BranchStep | SplitStep | TagStep | TopicOffStep | TopicOnStep | FieldStep | NotifyStep | FennecTaskStep | WebhookStep | OutreachStep | EndStep | WaitForStep;
export type StepKind = Step["kind"];
export type LaneKey = "yes" | "no" | "a" | "b";

export const ACTION_KINDS = ["tag", "topic_off", "topic_on", "field", "notify", "fennec_task", "webhook", "outreach"] as const satisfies readonly StepKind[];
export type ActionKindName = (typeof ACTION_KINDS)[number];
export const isActionKind = (kind: StepKind): kind is ActionKindName => (ACTION_KINDS as readonly string[]).includes(kind);

export interface JourneyDefinition {
  version: 1;
  topic_id: string | null;
  /** Fixed once the journey has started. Null in a draft that has none yet. */
  sender_id: string | null;
  time_zone: string;
  trigger: Trigger;
  entry: { daily_limit: number; reentry: "never" | "again"; reentry_after_days: number };
  steps: Step[];
  exit: { on_goal: boolean; on_stop_matching: boolean; when: Condition | null };
  goal: { condition: Condition; within_days: number } | null;
}

const STEP_ID = /^stp_[A-Za-z0-9]{12}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function newStepId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `stp_${Array.from(bytes, (b) => ID_ALPHABET[b % ID_ALPHABET.length]).join("")}`;
}

const ref = (what: string) => z.string({ invalid_type_error: `give ${what} as text` }).trim().min(1, `give ${what}`).max(64, `${what} is too long`);
const time = z.string({ invalid_type_error: "give a time as HH:MM, such as 09:00" }).regex(HHMM, "give a time as HH:MM, such as 09:00");
const whole = (what: string, min: number, max: number) =>
  z
    .number({ invalid_type_error: `give ${what} as a number` })
    .int(`give ${what} as a whole number`)
    .min(min, `${what} is at least ${min}`)
    .max(max, `${what} is at most ${max.toLocaleString("en-GB")}`);
const label = z.string({ invalid_type_error: "give the label as text" }).trim().max(JOURNEY_LIMITS.label, `keep a label under ${JOURNEY_LIMITS.label} characters`).default("");
const stepIdIn = z.string().regex(STEP_ID, "a step's id is stp_ and twelve letters and digits: leave it out for a new step").optional();

const rulesCondition = z.object({ kind: z.literal("rules"), rules: z.unknown() });
const segmentCondition = z.object({
  kind: z.literal("segment"),
  segment_id: ref("the segment's id"),
  frozen: z
    .object({ name: z.string(), segment_kind: z.enum(["dynamic", "frozen"]), rules: z.unknown().nullable(), at: z.string() })
    .nullable()
    .default(null),
});
const emailCondition = z.object({
  kind: z.literal("email"),
  step_id: z.string().regex(STEP_ID, "name the email by its step id, or null for any email of the journey").nullable().default(null),
  did: z.enum(["opened", "clicked", "clicked_link"], { errorMap: () => ({ message: "did is opened, clicked or clicked_link" }) }),
  link_position: whole("the link's place", 1, JOURNEY_LIMITS.linkPosition).nullable().default(null),
});
const activityCondition = z.object({
  kind: z.literal("activity"),
  match: z.unknown(),
  since: z
    .union([z.enum(["entered", "step"]), z.object({ days: whole("the days", 1, 365) })], { errorMap: () => ({ message: "since is entered, step or { days: 1 to 365 }" }) })
    .default("entered"),
});
const condition = z.discriminatedUnion("kind", [rulesCondition, segmentCondition, emailCondition, activityCondition], {
  errorMap: () => ({ message: "a condition's kind is rules, segment, email or activity" }),
});
const splitLaneIn = (steps: z.ZodType<StepIn, z.ZodTypeDef, unknown>) =>
  z.object({
    key: z.enum(["a", "b"], { errorMap: () => ({ message: "a split's paths are a and b" }) }),
    label: z.string({ invalid_type_error: "give a path's label as text" }).trim().max(JOURNEY_LIMITS.pathLabel, `keep a path's label under ${JOURNEY_LIMITS.pathLabel} characters`).default(""),
    share: whole("a path's share", JOURNEY_LIMITS.share.min, JOURNEY_LIMITS.share.max),
    steps: z.array(steps).max(JOURNEY_LIMITS.steps).default([]),
  });
const ruleOrSegment = z.discriminatedUnion("kind", [rulesCondition, segmentCondition], {
  errorMap: () => ({ message: "who enters is said by rules or a segment" }),
});

const trigger = z.discriminatedUnion(
  "kind",
  [
    z.object({ kind: z.literal("topic_joined"), topic_id: ref("the topic's id").nullable().default(null), include_imports: z.boolean().default(false) }),
    z.object({ kind: z.literal("form_signup"), form_id: ref("the form's id").nullable().default(null) }),
    z.object({ kind: z.literal("matches"), condition: ruleOrSegment, at_start: z.enum(["enter", "skip"]).default("skip") }),
    z.object({
      kind: z.literal("quiet"),
      days: whole("the days of quiet", JOURNEY_LIMITS.quietDays.min, JOURNEY_LIMITS.quietDays.max).default(JOURNEY_LIMITS.quietDays.default),
      min_sent: whole("the emails sent", JOURNEY_LIMITS.minSent.min, JOURNEY_LIMITS.minSent.max).default(JOURNEY_LIMITS.minSent.default),
      time: time.default("09:00"),
      at_start: z.enum(["enter", "skip"]).default("enter"),
    }),
    z.object({
      kind: z.literal("date"),
      date: z.enum(["added", "joined_topic", "attribute"], { errorMap: () => ({ message: "the date is added, joined_topic or attribute" }) }),
      attribute_key: z.string().trim().min(1).max(DOC_LIMITS.attributeKey, `keep the attribute's name under ${DOC_LIMITS.attributeKey} characters`).nullable().default(null),
      time: time.default("09:00"),
    }),
    z.object({
      kind: z.literal("deal_stage"),
      stage_ids: z.array(ref("a stage's id (list_fennec_stages)")).max(JOURNEY_LIMITS.dealStages, `name at most ${JOURNEY_LIMITS.dealStages} stages`).default([]),
      who: z.enum(["main", "everyone"], { errorMap: () => ({ message: "who is main (the deal's main contact) or everyone on the deal" }) }).default("main"),
    }),
    z.object({ kind: z.literal("activity"), match: z.unknown() }),
    z.object({
      kind: z.literal("score"),
      score_key: z.string().regex(/^(main|sgp_[A-Za-z0-9]{16})$/, "name the score: main, or an interest group's group_id (get_scoring)").default("main"),
      // Empty while not chosen yet: Before it starts asks for it.
      threshold_id: z.string().regex(/^(sth_[A-Za-z0-9]{16})?$/, "name the threshold (its threshold_id, get_scoring)").default(""),
      direction: z.enum(["up", "down"], { errorMap: () => ({ message: "the direction is up (reaches it) or down (falls below it)" }) }).default("up"),
    }),
    z.object({ kind: z.literal("meeting_booked") }),
    z.object({
      kind: z.literal("call_wrapped"),
      outcomes: z
        .array(z.string().trim().min(1, "an outcome is its key in Cape").max(80, "keep an outcome's key under 80 characters"))
        .max(JOURNEY_LIMITS.callOutcomes, `name at most ${JOURNEY_LIMITS.callOutcomes} outcomes`)
        .default([]),
    }),
    z.object({ kind: z.literal("release_signed") }),
  ],
  { errorMap: () => ({ message: "the trigger's kind is topic_joined, form_signup, matches, quiet, date, deal_stage, activity, score, meeting_booked, call_wrapped or release_signed" }) },
);

interface StepIn {
  id?: string;
  kind: StepKind;
  label: string;
  [k: string]: unknown;
}
const step: z.ZodType<StepIn, z.ZodTypeDef, unknown> = z.lazy(() =>
  z.discriminatedUnion(
    "kind",
    [
      z.object({
        id: stepIdIn,
        kind: z.literal("email"),
        label,
        subject: z.string({ invalid_type_error: "give the subject as text" }).max(JOURNEY_LIMITS.subject, `keep the subject under ${JOURNEY_LIMITS.subject} characters`).default(""),
        // Written into the document's own preview line: one place holds it.
        preheader: z.string().max(DOC_LIMITS.preheader, `keep the preview line under ${DOC_LIMITS.preheader} characters`).optional(),
        document: z.unknown(),
        sender_id: ref("the sender's id").nullable().default(null),
        past_cap: z.boolean({ invalid_type_error: "past_cap is true or false" }).optional(),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("wait"),
        label,
        for: z
          .object({ amount: whole("how long", JOURNEY_LIMITS.waitAmount.min, JOURNEY_LIMITS.waitAmount.max), unit: z.enum(WAIT_UNITS, { errorMap: () => ({ message: "the unit is hours, days or weeks" }) }) })
          .nullable()
          .default(null),
        until: z
          .object({
            days: z.array(z.enum(WEEKDAYS, { errorMap: () => ({ message: "days are mon, tue, wed, thu, fri, sat and sun" }) })).min(1, "name at least one day").max(7),
            time,
          })
          .nullable()
          .default(null),
      }),
      z.object({ id: stepIdIn, kind: z.literal("branch"), label, condition, yes: z.array(step).max(JOURNEY_LIMITS.steps).default([]), no: z.array(step).max(JOURNEY_LIMITS.steps).default([]) }),
      z.object({ id: stepIdIn, kind: z.literal("split"), label, lanes: z.array(splitLaneIn(step)).length(2, "a split has two paths, a and b") }),
      z.object({
        id: stepIdIn,
        kind: z.literal("wait_for"),
        label,
        until: z.discriminatedUnion(
          "kind",
          [
            z.object({ kind: z.literal("activity"), match: z.unknown() }),
            z.object({
              kind: z.literal("score"),
              score_key: z.string().regex(/^(main|sgp_[A-Za-z0-9]{16})$/, "name the score: main, or an interest group's group_id (get_scoring)").default("main"),
              threshold_id: z.string().regex(/^(sth_[A-Za-z0-9]{16})?$/, "name the threshold (its threshold_id, get_scoring)").default(""),
            }),
          ],
          { errorMap: () => ({ message: "it waits until { kind: activity, match } or { kind: score, threshold_id }" }) },
        ),
        within: z.object({ amount: whole("how long at most", 1, JOURNEY_LIMITS.waitAmount.max), unit: z.enum(WAIT_UNITS, { errorMap: () => ({ message: "the unit is hours, days or weeks" }) }) }),
        yes: z.array(step).max(JOURNEY_LIMITS.steps).default([]),
        no: z.array(step).max(JOURNEY_LIMITS.steps).default([]),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("tag"),
        label,
        tags: z.array(z.string({ invalid_type_error: "give each tag as text" })).max(JOURNEY_LIMITS.actionTags, `name at most ${JOURNEY_LIMITS.actionTags} tags`).default([]),
        remove: z.boolean().default(false),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("topic_off"),
        label,
        topic_ids: z.array(ref("the topic's id")).max(JOURNEY_LIMITS.actionTopics, `name at most ${JOURNEY_LIMITS.actionTopics} topics`).default([]),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("topic_on"),
        label,
        topic_ids: z.array(ref("the topic's id")).max(JOURNEY_LIMITS.actionTopics, `name at most ${JOURNEY_LIMITS.actionTopics} topics`).default([]),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("field"),
        label,
        attribute_key: z.string({ invalid_type_error: "give the attribute's name as text" }).trim().min(1, "name the attribute it sets").max(CONTACT_LIMITS.attributeKey, `keep the attribute's name under ${CONTACT_LIMITS.attributeKey} characters`),
        set: z.discriminatedUnion(
          "to",
          [
            z.object({ to: z.literal("text"), value: z.string({ invalid_type_error: "give the value as text" }).trim().min(1, "give the text it sets, or clear it").max(CONTACT_LIMITS.attributeValue, `keep the value under ${CONTACT_LIMITS.attributeValue} characters`) }),
            z.object({ to: z.literal("today") }),
            z.object({ to: z.literal("clear") }),
          ],
          { errorMap: () => ({ message: "set is { to: text, value }, { to: today } or { to: clear }" }) },
        ),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("notify"),
        label,
        member_ids: z.array(ref("the member's id")).max(JOURNEY_LIMITS.notifyMembers, `tell at most ${JOURNEY_LIMITS.notifyMembers} members`).default([]),
        note: z.string({ invalid_type_error: "give the note as text" }).trim().max(JOURNEY_LIMITS.note, `keep the note under ${JOURNEY_LIMITS.note} characters`).default(""),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("fennec_task"),
        label,
        title: z.string({ invalid_type_error: "give the task's title as text" }).trim().max(JOURNEY_LIMITS.taskTitle, `keep the task's title under ${JOURNEY_LIMITS.taskTitle} characters`).default(""),
        body: z.string({ invalid_type_error: "give the task's words as text" }).trim().max(JOURNEY_LIMITS.taskBody, `keep the task's words under ${JOURNEY_LIMITS.taskBody} characters`).default(""),
        due_business_days: whole("the business days until it is due", 0, JOURNEY_LIMITS.taskDueDays).default(1),
        assign: z
          .discriminatedUnion("to", [z.object({ to: z.literal("deal_owner") }), z.object({ to: z.literal("member"), member_id: ref("the member's id").nullable().default(null) })], {
            errorMap: () => ({ message: "assign is { to: deal_owner } or { to: member, member_id }" }),
          })
          .default({ to: "deal_owner" }),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("webhook"),
        label,
        destination_id: ref("the destination's id").nullable().default(null),
        send: z.array(z.enum(SEND_PARTS, { errorMap: () => ({ message: `send names ${SEND_PARTS.join(", ")}` }) })).default(["email"]),
        attribute_keys: z
          .array(z.string({ invalid_type_error: "give each attribute's name as text" }).trim().min(1).max(CONTACT_LIMITS.attributeKey, `keep an attribute's name under ${CONTACT_LIMITS.attributeKey} characters`))
          .max(JOURNEY_LIMITS.webhookAttributes, `send at most ${JOURNEY_LIMITS.webhookAttributes} attributes`)
          .default([]),
      }),
      z.object({
        id: stepIdIn,
        kind: z.literal("outreach"),
        label,
        sequence_id: ref("the sequence's id").nullable().default(null),
        reason: z.string({ invalid_type_error: "give the reason as text" }).trim().max(JOURNEY_LIMITS.note, `keep the reason under ${JOURNEY_LIMITS.note} characters`).default(""),
      }),
      z.object({ id: stepIdIn, kind: z.literal("end"), label }),
    ],
    { errorMap: () => ({ message: `a step's kind is ${STEP_KIND_NAMES.join(", ").replace(/, (\w+)$/, " or $1")}` }) },
  ),
);

const definitionSchema = z.object({
  version: z.literal(1, { errorMap: () => ({ message: "the version is 1" }) }).default(1),
  topic_id: ref("the topic's id").nullable().default(null),
  sender_id: ref("the sender's id").nullable().default(null),
  time_zone: z.string({ invalid_type_error: "give the time zone as a name, such as Europe/London" }).trim().min(1, "give the time zone").max(64).default("UTC"),
  trigger,
  entry: z
    .object({
      daily_limit: whole("the daily entry limit", JOURNEY_LIMITS.dailyLimit.min, JOURNEY_LIMITS.dailyLimit.max).default(JOURNEY_LIMITS.dailyLimit.default),
      reentry: z.enum(["never", "again"], { errorMap: () => ({ message: "re-entry is never or again" }) }).default("never"),
      reentry_after_days: whole("the days before another pass", JOURNEY_LIMITS.reentryDays.min, JOURNEY_LIMITS.reentryDays.max).default(JOURNEY_LIMITS.reentryDays.default),
    })
    .default({}),
  steps: z.array(step).max(JOURNEY_LIMITS.steps).default([]),
  exit: z.object({ on_goal: z.boolean().default(false), on_stop_matching: z.boolean().default(false), when: condition.nullable().default(null) }).default({}),
  goal: z
    .object({ condition, within_days: whole("the goal's days", JOURNEY_LIMITS.goalDays.min, JOURNEY_LIMITS.goalDays.max).default(JOURNEY_LIMITS.goalDays.default) })
    .nullable()
    .default(null),
});

const STEP_KIND_NAMES = ["email", "wait", "branch", "split", "tag", "topic_off", "topic_on", "field", "notify", "fennec_task", "webhook", "outreach", "end"] as const satisfies readonly StepKind[];

const LANE = { yes: "its yes lane", no: "its no lane" } as const;

function placeWords(path: ReadonlyArray<string | number>): string {
  const parts: string[] = [];
  let i = 0;
  if (path[0] === "steps") {
    i = 1;
    while (typeof path[i] === "number") {
      parts.push(`${parts.length ? "step" : "Step"} ${(path[i] as number) + 1}`);
      if (path[i + 1] === "yes" || path[i + 1] === "no") {
        parts.push(LANE[path[i + 1] as "yes" | "no"]);
        i += 2;
      } else if (path[i + 1] === "lanes" && typeof path[i + 2] === "number") {
        parts.push(`its path ${path[i + 2] === 0 ? "A" : "B"}`);
        if (path[i + 3] !== "steps") break;
        i += 4;
      } else break;
    }
    return parts.join(", ") || "The steps";
  }
  const top: Record<string, string> = { trigger: "The trigger", entry: "Entry", exit: "Leaving", goal: "The goal", time_zone: "The time zone", topic_id: "The topic", sender_id: "The sender" };
  return top[String(path[0])] ?? "The journey";
}

function sentence(place: string, message: string): string {
  const m = message.replace(/\.$/, "");
  return `${place}: ${m}.`;
}

/** Refused before they are read (and recursed into). */
function deepest(raw: unknown, depth = 0): number {
  if (!Array.isArray(raw)) return depth;
  let d = depth;
  for (const s of raw) {
    if (s && typeof s === "object" && ((s as { kind?: unknown }).kind === "branch" || (s as { kind?: unknown }).kind === "wait_for")) {
      const b = s as { yes?: unknown; no?: unknown };
      d = Math.max(d, deepest(b.yes, depth + 1), deepest(b.no, depth + 1));
    }
    if (s && typeof s === "object" && (s as { kind?: unknown }).kind === "split") {
      const lanes = (s as { lanes?: unknown }).lanes;
      if (Array.isArray(lanes)) for (const l of lanes) d = Math.max(d, deepest((l as { steps?: unknown } | null)?.steps, depth + 1));
    }
  }
  return d;
}

/** `keep` gives an email step that came without a document the one it had. */
export function readDefinition(raw: unknown, opts: { keep?: (stepId: string) => EmailDocument | null } = {}): { definition: JourneyDefinition } | { error: string } {
  let bytes = 0;
  try {
    bytes = JSON.stringify(raw ?? null).length;
  } catch {
    return { error: "This is not a journey's definition: it cannot be read." };
  }
  if (bytes > JOURNEY_LIMITS.bytes) return { error: `This definition is too large to keep: ${Math.round(bytes / 1000)} KB. Take some emails out.` };
  if (deepest((raw as { steps?: unknown } | null)?.steps) > 10) return { error: "If / else and split steps nest at most 3 deep: move the deepest one up a level." };
  const parsed = definitionSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { error: sentence(placeWords(issue.path), issue.message) };
  }
  const d = parsed.data;
  const readCondition = (c: z.infer<typeof condition>, place: string): Condition | { error: string } => {
    if (c.kind === "rules") {
      const r = readRules(c.rules);
      return "error" in r ? { error: sentence(place, r.error) } : { kind: "rules", rules: r.rules };
    }
    if (c.kind === "segment") {
      let frozen: FrozenSegment | null = null;
      if (c.frozen) {
        const rules = c.frozen.rules === null ? null : readRules(c.frozen.rules);
        if (rules && "error" in rules) return { error: sentence(place, rules.error) };
        frozen = { name: c.frozen.name, segment_kind: c.frozen.segment_kind, rules: rules ? rules.rules : null, at: c.frozen.at };
      }
      return { kind: "segment", segment_id: c.segment_id, frozen };
    }
    if (c.kind === "activity") {
      const match = readActivityMatch(c.match);
      return "error" in match ? { error: sentence(place, match.error) } : { kind: "activity", match, since: c.since };
    }
    if (c.did === "clicked_link" && c.link_position === null) return { error: sentence(place, "say which link, by its place in the email (link_position)") };
    return { kind: "email", step_id: c.step_id, did: c.did, link_position: c.did === "clicked_link" ? c.link_position : null };
  };

  const ids = new Set<string>();
  let emails = 0;
  const readSteps = (list: StepIn[], path: Array<string | number>): Step[] | { error: string } => {
    const out: Step[] = [];
    for (const [i, s] of list.entries()) {
      const here = [...path, i];
      const place = placeWords(here);
      const id = s.id && !ids.has(s.id) ? s.id : newStepId();
      if (s.id && ids.has(s.id)) return { error: sentence(place, `its id ${s.id} is another step's: give each step its own, or leave the id out for a new step`) };
      ids.add(id);
      if (s.kind === "email") {
        emails++;
        const e = s as unknown as { label: string; subject: string; preheader?: string; document: unknown; sender_id: string | null; past_cap?: boolean };
        let docIn = e.document;
        if (docIn === undefined || docIn === null) docIn = (s.id && opts.keep?.(s.id)) || null;
        if (docIn === null) return { error: sentence(place, "give the email's document (list_email_blocks says what it holds), or start from a starter") };
        const checked = checkDocument(docIn);
        if (!checked.document) return { error: sentence(place, checked.problems[0]?.sentence ?? "the email cannot be read") };
        const hard = checked.problems.find((p) => p.level === "fix");
        if (hard) return { error: sentence(place, hard.sentence) };
        const document = e.preheader === undefined ? checked.document : { ...checked.document, settings: { ...checked.document.settings, preheader: e.preheader.trim() } };
        out.push({ id, kind: "email", label: e.label || `Email ${emails}`, subject: e.subject.replace(/\s+/g, " ").trim(), document, sender_id: e.sender_id, ...(e.past_cap ? { past_cap: true as const } : {}) });
      } else if (s.kind === "wait") {
        const w = s as unknown as WaitStep;
        const days = w.until ? WEEKDAYS.filter((d) => w.until!.days.includes(d)) : null;
        out.push({ id, kind: "wait", label: w.label || "Wait", for: w.for, until: w.until ? { days: days!, time: w.until.time } : null });
      } else if (s.kind === "branch") {
        const b = s as unknown as { label: string; condition: z.infer<typeof condition>; yes: StepIn[]; no: StepIn[] };
        const c = readCondition(b.condition, place);
        if ("error" in c) return c;
        // Ids are minted in reading order: the step, then its lanes in order.
        const yes = readSteps(b.yes, [...here, "yes"]);
        if ("error" in yes) return yes;
        const no = readSteps(b.no, [...here, "no"]);
        if ("error" in no) return no;
        out.push({ id, kind: "branch", label: b.label || "If / else", condition: c, yes, no });
      } else if (s.kind === "wait_for") {
        const w = s as unknown as { label: string; until: { kind: "activity"; match: unknown } | { kind: "score"; score_key: string; threshold_id: string }; within: { amount: number; unit: WaitUnit }; yes: StepIn[]; no: StepIn[] };
        let until: WaitForStep["until"];
        if (w.until.kind === "activity") {
          const match = readActivityMatch(w.until.match);
          if ("error" in match) return { error: sentence(place, match.error) };
          until = { kind: "activity", match };
        } else until = { kind: "score", score_key: w.until.score_key, threshold_id: w.until.threshold_id };
        const hours = w.within.amount * WAIT_UNIT_HOURS[w.within.unit];
        if (hours > JOURNEY_LIMITS.waitForDays * 24) return { error: sentence(place, `it waits at most ${JOURNEY_LIMITS.waitForDays} days`) };
        const yes = readSteps(w.yes, [...here, "yes"]);
        if ("error" in yes) return yes;
        const no = readSteps(w.no, [...here, "no"]);
        if ("error" in no) return no;
        out.push({ id, kind: "wait_for", label: w.label || "Wait until", until, within: w.within, yes, no });
      } else if (s.kind === "split") {
        const sp = s as unknown as { label: string; lanes: Array<{ key: "a" | "b"; label: string; share: number; steps: StepIn[] }> };
        const [a, b] = sp.lanes as [(typeof sp.lanes)[number], (typeof sp.lanes)[number]];
        if (a.key !== "a" || b.key !== "b") return { error: sentence(place, "its paths are a, then b") };
        if (a.share + b.share !== 100) return { error: sentence(place, `the two paths' shares add up to 100, and these add up to ${a.share + b.share}`) };
        const aSteps = readSteps(a.steps, [...here, "lanes", 0, "steps"]);
        if ("error" in aSteps) return aSteps;
        const bSteps = readSteps(b.steps, [...here, "lanes", 1, "steps"]);
        if ("error" in bSteps) return bSteps;
        out.push({
          id,
          kind: "split",
          label: sp.label || "Split",
          lanes: [
            { key: "a", label: a.label || "Path A", share: a.share, steps: aSteps },
            { key: "b", label: b.label || "Path B", share: b.share, steps: bSteps },
          ],
        });
      } else if (s.kind === "tag") {
        const t = s as unknown as { label: string; tags: string[]; remove: boolean };
        const tags = checkTags(t.tags);
        if (!Array.isArray(tags)) return { error: sentence(place, tags.error) };
        out.push({ id, kind: "tag", label: t.label || (t.remove ? "Take a tag off" : "Tag"), tags, remove: t.remove });
      } else if (s.kind === "topic_off") {
        const t = s as unknown as { label: string; topic_ids: string[] };
        out.push({ id, kind: "topic_off", label: t.label || "Take off a topic", topic_ids: [...new Set(t.topic_ids)] });
      } else if (s.kind === "topic_on") {
        const t = s as unknown as { label: string; topic_ids: string[] };
        out.push({ id, kind: "topic_on", label: t.label || "Put on a topic", topic_ids: [...new Set(t.topic_ids)] });
      } else if (s.kind === "field") {
        const f = s as unknown as { label: string; attribute_key: string; set: FieldSet };
        out.push({ id, kind: "field", label: f.label || "Set a field", attribute_key: f.attribute_key, set: f.set.to === "text" ? { to: "text", value: f.set.value } : { to: f.set.to } });
      } else if (s.kind === "notify") {
        const n = s as unknown as { label: string; member_ids: string[]; note: string };
        out.push({ id, kind: "notify", label: n.label || "Tell a member", member_ids: [...new Set(n.member_ids)], note: n.note });
      } else if (s.kind === "fennec_task") {
        const t = s as unknown as { label: string; title: string; body: string; due_business_days: number; assign: TaskAssign };
        out.push({ id, kind: "fennec_task", label: t.label || "Task in Fennec", title: t.title, body: t.body, due_business_days: t.due_business_days, assign: t.assign.to === "member" ? { to: "member", member_id: t.assign.member_id } : { to: "deal_owner" } });
      } else if (s.kind === "webhook") {
        const w = s as unknown as { label: string; destination_id: string | null; send: SendPart[]; attribute_keys: string[] };
        out.push({ id, kind: "webhook", label: w.label || "Webhook", destination_id: w.destination_id, send: SEND_PARTS.filter((p) => w.send.includes(p)), attribute_keys: [...new Set(w.attribute_keys)] });
      } else if (s.kind === "outreach") {
        const o = s as unknown as { label: string; sequence_id: string | null; reason: string };
        out.push({ id, kind: "outreach", label: o.label || "Add to outreach", sequence_id: o.sequence_id, reason: o.reason });
      } else {
        out.push({ id, kind: "end", label: s.label || "End" });
      }
    }
    return out;
  };
  const steps = readSteps(d.steps as StepIn[], ["steps"]);
  if ("error" in steps) return steps;

  let trig: Trigger;
  if (d.trigger.kind === "matches") {
    const c = readCondition(d.trigger.condition, "The trigger");
    if ("error" in c) return c;
    trig = { kind: "matches", condition: c as RulesOrSegment, at_start: d.trigger.at_start };
  } else if (d.trigger.kind === "date") {
    if (d.trigger.date === "attribute" && !d.trigger.attribute_key) return { error: "The trigger: name the attribute that holds the date (attribute_key)." };
    trig = { ...d.trigger, attribute_key: d.trigger.date === "attribute" ? d.trigger.attribute_key : null };
  } else if (d.trigger.kind === "activity") {
    const match = readActivityMatch(d.trigger.match);
    if ("error" in match) return { error: `The trigger: ${match.error}` };
    trig = { kind: "activity", match };
  } else trig = d.trigger;

  const when = d.exit.when ? readCondition(d.exit.when, "Leaving") : null;
  if (when && "error" in when) return when;
  const goalCondition = d.goal ? readCondition(d.goal.condition, "The goal") : null;
  if (goalCondition && "error" in goalCondition) return goalCondition;

  return {
    definition: {
      version: 1,
      topic_id: d.topic_id,
      sender_id: d.sender_id,
      time_zone: d.time_zone,
      trigger: trig,
      entry: d.entry,
      steps,
      exit: { on_goal: d.exit.on_goal, on_stop_matching: d.exit.on_stop_matching, when: when as Condition | null },
      goal: d.goal && goalCondition ? { condition: goalCondition as Condition, within_days: d.goal.within_days } : null,
    },
  };
}

export function lanesOf(step: Step): Array<[LaneKey, Step[]]> {
  if (step.kind === "branch" || step.kind === "wait_for") return [["yes", step.yes], ["no", step.no]];
  if (step.kind === "split") return [["a", step.lanes[0].steps], ["b", step.lanes[1].steps]];
  return [];
}

export function withLanes<S extends Step>(step: S, lists: Step[][]): S {
  const now = lanesOf(step);
  if (now.every(([, list], i) => list === lists[i])) return step;
  if (step.kind === "branch" || step.kind === "wait_for") return { ...step, yes: lists[0]!, no: lists[1]! };
  if (step.kind === "split") return { ...step, lanes: [{ ...step.lanes[0], steps: lists[0]! }, { ...step.lanes[1], steps: lists[1]! }] };
  return step;
}

export const hasLanes = (step: Step): step is BranchStep | SplitStep | WaitForStep => step.kind === "branch" || step.kind === "split" || step.kind === "wait_for";

export interface Place {
  step: Step;
  list: Step[];
  index: number;
  /** The if / else or split whose lane holds this step's list, or null on the main path. */
  parent: Place | null;
  lane: LaneKey | null;
  depth: number;
  order: number;
}

export function places(def: Pick<JourneyDefinition, "steps">): Place[] {
  const out: Place[] = [];
  const walk = (list: Step[], parent: Place | null, lane: LaneKey | null, depth: number) => {
    list.forEach((step, index) => {
      const p: Place = { step, list, index, parent, lane, depth, order: out.length };
      out.push(p);
      for (const [key, steps] of lanesOf(step)) walk(steps, p, key, depth + 1);
    });
  };
  walk(def.steps, null, null, 0);
  return out;
}

/** One step's place, or null for an id the definition does not hold. */
export function placeOf(def: Pick<JourneyDefinition, "steps">, stepId: string): Place | null {
  return places(def).find((p) => p.step.id === stepId) ?? null;
}

/** One step, or null. */
export function findStep(def: Pick<JourneyDefinition, "steps">, stepId: string): Step | null {
  return placeOf(def, stepId)?.step ?? null;
}

/** Not into its lanes: the next in its list, else after its branch. */
export function nextAfter(def: Pick<JourneyDefinition, "steps">, stepId: string): string | null {
  const p = placeOf(def, stepId);
  return p ? afterPlace(p) : null;
}

function afterPlace(p: Place): string | null {
  const next = p.list[p.index + 1];
  if (next) return next.id;
  return p.parent ? afterPlace(p.parent) : null;
}

export function laneStart(def: Pick<JourneyDefinition, "steps">, stepId: string, lane: LaneKey): string | null {
  const p = placeOf(def, stepId);
  if (!p) return null;
  const found = lanesOf(p.step).find(([key]) => key === lane);
  if (!found) return null;
  return found[1][0]?.id ?? afterPlace(p);
}

/** The first step of the path, or null for a path with none. */
export const firstStep = (def: Pick<JourneyDefinition, "steps">): string | null => def.steps[0]?.id ?? null;

export function ancestors(def: Pick<JourneyDefinition, "steps">, stepId: string): Step[] {
  const out: Step[] = [];
  let p = placeOf(def, stepId);
  while (p) {
    out.unshift(...p.list.slice(0, p.index));
    p = p.parent;
  }
  return out;
}

export function stepsAfter(def: Pick<JourneyDefinition, "steps">, stepId: string): Step[] {
  const all = (s: Step): Step[] => [s, ...lanesOf(s).flatMap(([, lane]) => lane.flatMap(all))];
  const out: Step[] = [];
  for (let p = placeOf(def, stepId); p; p = p.parent) for (const s of p.list.slice(p.index + 1)) out.push(...all(s));
  return out;
}

export const emailSteps = (def: Pick<JourneyDefinition, "steps">): EmailStep[] => places(def).flatMap((p) => (p.step.kind === "email" ? [p.step] : []));

export function conditionsOf(def: JourneyDefinition): Array<{ where: "trigger" | "branch" | "exit" | "goal"; stepId: string | null; condition: Condition }> {
  const out: Array<{ where: "trigger" | "branch" | "exit" | "goal"; stepId: string | null; condition: Condition }> = [];
  if (def.trigger.kind === "matches") out.push({ where: "trigger", stepId: null, condition: def.trigger.condition });
  for (const p of places(def)) if (p.step.kind === "branch") out.push({ where: "branch", stepId: p.step.id, condition: p.step.condition });
  if (def.exit.when) out.push({ where: "exit", stepId: null, condition: def.exit.when });
  if (def.goal) out.push({ where: "goal", stepId: null, condition: def.goal.condition });
  return out;
}

export const segmentIdsOf = (def: JourneyDefinition): string[] => [...new Set(conditionsOf(def).flatMap((c) => (c.condition.kind === "segment" ? [c.condition.segment_id] : [])))];

export interface DefinitionProblem {
  level: "fix" | "advice";
  sentence: string;
  stepId?: string;
}

const named = (s: Step): string => `“${s.label}”`;

/** A draft may be saved with any of these; a start or a publish refuses on the first `fix`. */
export function checkDefinition(def: JourneyDefinition): DefinitionProblem[] {
  const out: DefinitionProblem[] = [];
  const all = places(def);
  const fix = (sentence: string, stepId?: string) => out.push(stepId ? { level: "fix", sentence, stepId } : { level: "fix", sentence });
  const emails = all.filter((p) => p.step.kind === "email");
  if (all.length > JOURNEY_LIMITS.steps) fix(`A journey holds at most ${JOURNEY_LIMITS.steps} steps: this one has ${all.length}.`);
  if (emails.length > JOURNEY_LIMITS.emails) fix(`A journey sends at most ${JOURNEY_LIMITS.emails} emails: this one has ${emails.length}.`);
  if (emails.length === 0) fix("Add an email: a journey with none sends nothing.");
  const deepestBranch = all.filter((p) => hasLanes(p.step)).reduce((d, p) => Math.max(d, p.depth + 1), 0);
  if (deepestBranch > JOURNEY_LIMITS.depth) fix(`If / else and split steps nest at most ${JOURNEY_LIMITS.depth} deep: move the deepest one up a level.`);
  if (!isZone(def.time_zone)) fix(`“${def.time_zone}” is not a time zone this server knows: use a name such as Europe/London.`);

  for (const p of all) {
    const s = p.step;
    if (s.kind === "email" && !s.subject) fix(`${named(s)} has no subject: write one.`, s.id);
    if (s.kind === "wait") {
      if (s.for && s.until) fix(`${named(s)} waits for a time or until a day, not both: choose one.`, s.id);
      if (!s.for && !s.until) fix(`${named(s)} needs how long to wait, or until when.`, s.id);
      if (s.for && s.for.unit === "weeks" && s.for.amount > 52) fix(`${named(s)} waits at most 52 weeks.`, s.id);
      if (s.for && s.for.unit === "hours" && s.for.amount > 24 * 30) fix(`${named(s)} waits at most 720 hours: say it in days.`, s.id);
    }
    if (s.kind === "end" && p.index < p.list.length - 1) fix(`Nothing after ${named(s)} is reached: remove the end, or the steps after it.`, s.id);
    if (s.kind === "tag" && !s.tags.length) fix(`${named(s)} names no tag: name at least one.`, s.id);
    if (s.kind === "topic_off" && !s.topic_ids.length) fix(`${named(s)} names no topic: choose at least one.`, s.id);
    if (s.kind === "topic_on" && !s.topic_ids.length) fix(`${named(s)} names no topic: choose at least one.`, s.id);
    if (s.kind === "notify" && !s.member_ids.length) fix(`${named(s)} tells nobody: choose at least one member.`, s.id);
    if (s.kind === "fennec_task" && !s.title) fix(`${named(s)} has no title: say what the task is.`, s.id);
    if (s.kind === "fennec_task" && s.assign.to === "member" && !s.assign.member_id) fix(`${named(s)} is for a member, and none is chosen: choose one, or leave it to the deal's owner.`, s.id);
    if (s.kind === "webhook" && !s.destination_id) fix(`${named(s)} has nowhere to post: choose a webhook a manager added.`, s.id);
    if (s.kind === "outreach" && !s.sequence_id) fix(`${named(s)} has no sequence: choose the outreach sequence it adds people to.`, s.id);
    // Anyone who left that sequence by their own act is passed over, so the step does little.
    const startsOn = def.trigger.kind === "activity" && (def.trigger.match.kind === "outreach_reply" || def.trigger.match.kind === "outreach_click") ? (def.trigger.match as { sequence_id?: string | null }).sequence_id : null;
    if (s.kind === "outreach" && s.sequence_id && startsOn === s.sequence_id) {
      out.push({ level: "advice", sentence: `${named(s)} adds people to the sequence the journey starts on: someone who replied to it or left it is never added back, so choose another sequence.`, stepId: s.id });
    }
    // People taken off the journey's own topic can be sent nothing more by it: an email after that step never goes.
    if (s.kind === "topic_off" && def.topic_id && s.topic_ids.includes(def.topic_id) && stepsAfter(def, s.id).some((x) => x.kind === "email")) {
      fix(`Emails after ${named(s)} cannot go: it is this journey's own topic. Move the step after the last email, or take people off another topic.`, s.id);
    }
    if (s.kind === "split" && s.lanes[0].steps.length === 0 && s.lanes[1].steps.length === 0) {
      out.push({ level: "advice", sentence: `Both paths of ${named(s)} are empty: nobody is treated differently.`, stepId: s.id });
    }
    if (s.kind === "branch" && s.condition.kind === "email" && s.condition.step_id) {
      const read = s.condition.step_id;
      const target = all.find((q) => q.step.id === read);
      const before = ancestors(def, s.id);
      if (!target || target.step.kind !== "email") fix(`${named(s)} reads a step that is not an email of this journey: name one of its emails, or any email.`, s.id);
      else if (!before.some((a) => a.id === read)) {
        fix(
          target.order > p.order
            ? `${named(s)} reads ${named(target.step)}, which comes after it: a condition can only read an email that goes before it.`
            : `${named(s)} reads ${named(target.step)}, which not everyone passes on the way to it: name an email on every way there, or any email.`,
          s.id,
        );
      }
    }
    // A condition on an email straight after it: nobody has had time to open or click.
    if (s.kind === "branch" && s.condition.kind === "email" && p.index > 0) {
      const prev = p.list[p.index - 1]!;
      if (prev.kind === "email" && (s.condition.step_id === null || s.condition.step_id === prev.id)) {
        out.push({ level: "advice", sentence: `A condition on ${named(prev)} straight after it reads too soon: put a wait between them.`, stepId: s.id });
      }
    }
  }
  for (const [where, c] of [["Leaving", def.exit.when], ["The goal", def.goal?.condition ?? null]] as const) {
    if (c?.kind === "email" && c.step_id && !emails.some((e) => e.step.id === c.step_id)) fix(`${where} reads a step that is not an email of this journey: name one of its emails, or any email.`);
  }
  if (def.exit.on_goal && !def.goal) fix("It leaves on reaching the goal, but has no goal: set one, or turn that off.");
  if (!def.goal && all.some((p) => p.step.kind === "split")) out.push({ level: "advice", sentence: "Set a goal to compare the paths by; without one they are compared by clicks." });
  if (def.exit.on_stop_matching && def.trigger.kind !== "matches" && def.trigger.kind !== "quiet") {
    fix("Only a journey that starts when someone matches rules, or goes quiet, can leave when they no longer match.");
  }
  return out;
}
