import type { IconName } from "@/packages/brand/react/icons";
import { JOURNEY_LIMITS, WAIT_UNITS, WEEKDAYS, type StepKind, type TriggerKind } from "../definition";
import { HEAD } from "@/lib/brand/head";
import { KIND_LABELS } from "../words";

/** A new kind is one entry here, one engine module, and one value in `journey_step_runs`' kind check. Client-safe. */

export interface KindField {
  name: string;
  takes: string;
  required?: boolean;
}

export const STEP_GROUPS = [
  { id: "send", label: "Send" },
  { id: "decide", label: "Wait and decide" },
  { id: "do", label: "Do" },
  { id: "stop", label: "Stop" },
] as const;
export type StepGroup = (typeof STEP_GROUPS)[number]["id"];

export interface StepKindDef {
  kind: StepKind;
  label: string;
  icon: IconName;
  /** It leaves the company (an email, a webhook): never run before a person releases the journey. */
  goesOut: boolean;
  about: string;
  group: StepGroup;
  fields: KindField[];
}

export interface TriggerKindDef {
  kind: TriggerKind;
  label: string;
  icon: IconName;
  about: string;
  cadence: "minute" | "five_minutes" | "daily";
  fields: KindField[];
}

const CONDITION =
  "a condition: { kind: rules, rules } (release 1's rule tree, list_segment_fields), { kind: segment, segment_id }, or { kind: email, step_id (an email before it, or null for any), did: opened | clicked | clicked_link, link_position }";

export const STEP_KINDS: Record<StepKind, StepKindDef> = {
  email: {
    kind: "email",
    label: KIND_LABELS.email,
    icon: "mail",
    goesOut: true,
    about: "Sends one email, under the same consent, limits and pauses as the Emails page's.",
    group: "send",
    fields: [
      { name: "label", takes: `its name on the path, at most ${JOURNEY_LIMITS.label} characters` },
      { name: "subject", takes: `the subject line, at most ${JOURNEY_LIMITS.subject} characters`, required: true },
      { name: "preheader", takes: "the preview line (written into the document's settings)" },
      { name: "document", takes: "the email document (list_email_blocks); leave it out on update_journey to keep the one it has", required: true },
      { name: "sender_id", takes: "its own sender, or null for the journey's" },
      { name: "past_cap", takes: "true: it goes even to people at the frequency cap (set_frequency_cap); else they wait for it until they are under the cap" },
    ],
  },
  wait: {
    kind: "wait",
    label: KIND_LABELS.wait,
    icon: "hourglass",
    goesOut: false,
    about: "Waits a while, or until a weekday at a time in the journey's zone. Exactly one of for and until.",
    group: "decide",
    fields: [
      { name: "for", takes: `{ amount: ${JOURNEY_LIMITS.waitAmount.min} to ${JOURNEY_LIMITS.waitAmount.max}, unit: ${WAIT_UNITS.join(" | ")} } or null` },
      { name: "until", takes: `{ days: [${WEEKDAYS.join(", ")}], time: HH:MM } or null` },
    ],
  },
  wait_for: {
    kind: "wait_for",
    label: KIND_LABELS.wait_for,
    icon: "hourglass",
    goesOut: false,
    about:
      "Waits until they do something (a live activity after they reach it, as list_activity_kinds describes a match) or their score reaches a threshold, at most a while; then the yes lane (did it) or the no lane (not in time). Someone already over the threshold goes down yes at once.",
    group: "decide",
    fields: [
      { name: "until", takes: "{ kind: activity, match } or { kind: score, threshold_id, score_key? }", required: true },
      { name: "within", takes: `{ amount, unit: ${WAIT_UNITS.join(" | ")} }, at most ${JOURNEY_LIMITS.waitForDays} days in all`, required: true },
      { name: "yes", takes: "the steps of the did it lane" },
      { name: "no", takes: "the steps of the not in time lane" },
    ],
  },
  branch: {
    kind: "branch",
    label: KIND_LABELS.branch,
    icon: "split",
    goesOut: false,
    about: "Takes the yes lane or the no lane by a condition; both lanes join again below it. Clicked counts only clicks a person likely made.",
    group: "decide",
    fields: [
      { name: "condition", takes: CONDITION, required: true },
      { name: "yes", takes: "the steps when it holds" },
      { name: "no", takes: "the steps when it does not" },
    ],
  },
  split: {
    kind: "split",
    label: KIND_LABELS.split,
    icon: "percent",
    goesOut: false,
    about: "Sends each person down path A or B by share. A person always gets the same path in this journey. Both paths join again below it.",
    group: "decide",
    fields: [
      {
        name: "lanes",
        takes: `two paths, [{ key: a, label (at most ${JOURNEY_LIMITS.pathLabel} characters, "Path A" by default), share (${JOURNEY_LIMITS.share.min} to ${JOURNEY_LIMITS.share.max}), steps }, { key: b, ... }]; the shares add up to 100`,
        required: true,
      },
    ],
  },
  tag: {
    kind: "tag",
    label: KIND_LABELS.tag,
    icon: "tag",
    goesOut: false,
    about: "Adds tags, or takes them off with remove: true. A person who has them already is passed over.",
    group: "do",
    fields: [
      { name: "tags", takes: `1 to ${JOURNEY_LIMITS.actionTags} tags`, required: true },
      { name: "remove", takes: "true to take the tags off (false by default)" },
    ],
  },
  topic_off: {
    kind: "topic_off",
    label: KIND_LABELS.topic_off,
    icon: "bell-off",
    goesOut: false,
    about: "Takes people off topics, recorded in their consent as this journey's doing.",
    group: "do",
    fields: [{ name: "topic_ids", takes: `1 to ${JOURNEY_LIMITS.actionTopics} topics (list_topics)`, required: true }],
  },
  topic_on: {
    kind: "topic_on",
    label: KIND_LABELS.topic_on,
    icon: "user-check",
    goesOut: false,
    about:
      "Puts people on topics as existing customers: their consent recorded with basis customer and this journey as its source. Never anyone who left the topic or is on the do-not-mail list; refused while the company keeps journeys to taking people off topics (set_journey_topics_rule).",
    group: "do",
    fields: [{ name: "topic_ids", takes: `1 to ${JOURNEY_LIMITS.actionTopics} topics (list_topics)`, required: true }],
  },
  field: {
    kind: "field",
    label: KIND_LABELS.field,
    icon: "pencil-line",
    goesOut: false,
    about: "Sets an attribute to a text, today's date (YYYY-MM-DD in the journey's zone), or clears it.",
    group: "do",
    fields: [
      { name: "attribute_key", takes: "the attribute's name", required: true },
      { name: "set", takes: "{ to: text, value } | { to: today } | { to: clear }", required: true },
    ],
  },
  notify: {
    kind: "notify",
    label: KIND_LABELS.notify,
    icon: "bell",
    goesOut: false,
    about: "A note in the bell of up to five members, folded while unread. Names no contact: its link shows who reached the step.",
    group: "do",
    fields: [
      { name: "member_ids", takes: `1 to ${JOURNEY_LIMITS.notifyMembers} people who can use the app (list_members)`, required: true },
      { name: "note", takes: `what the bell says, at most ${JOURNEY_LIMITS.note} characters` },
    ],
  },
  fennec_task: {
    kind: "fennec_task",
    label: KIND_LABELS.fennec_task,
    icon: "list-todo",
    goesOut: true,
    about:
      "A task on the person in Fennec, made once per pass: for the deal's owner (the owner of their most recently changed open deal while active there), or a member while they are active in Fennec, else the deal's owner; due a number of business days on, at Fennec's close of business. The person goes on at once; the task is sent by itself. Only while the link to Fennec is on; a person not in Fennec is passed over.",
    group: "do",
    fields: [
      { name: "title", takes: "what the task says, at most 200 characters; {first_name} {last_name} {email} {company} {journey} are filled in", required: true },
      { name: "body", takes: "its words, at most 2,000 characters, with the same fields" },
      { name: "due_business_days", takes: "0 (by today's close) to 30; 1 by default" },
      { name: "assign", takes: "{ to: deal_owner } (by default) or { to: member, member_id }" },
    ],
  },
  webhook: {
    kind: "webhook",
    label: KIND_LABELS.webhook,
    icon: "webhook",
    goesOut: true,
    about: "A signed POST of the parts you choose to a webhook destination a manager added (list_destinations), signed as the suite signs its events. The person goes on at once; the post is tried again by itself.",
    group: "do",
    fields: [
      { name: "destination_id", takes: "a webhook destination (list_destinations, kind webhook)", required: true },
      { name: "send", takes: `any of email, name, company, tags, fennec_id (the contact's ${HEAD.name} id always goes)` },
      { name: "attribute_keys", takes: `up to ${JOURNEY_LIMITS.webhookAttributes} attribute names to send` },
    ],
  },
  outreach: {
    kind: "outreach",
    label: KIND_LABELS.outreach,
    icon: "user-plus",
    goesOut: true,
    about:
      "Adds the person to an outreach sequence, as any journey's add does: within the sequence's daily limit (beyond it they wait for a place), and only while its Start lets rules and journeys add people (else they wait for a person). Someone already in a sequence, or left out by its rules, is passed over. The frequency cap neither counts nor waits.",
    group: "do",
    fields: [
      { name: "sequence_id", takes: "an outreach sequence (list_sequences)", required: true },
      { name: "reason", takes: `why now, at most ${JOURNEY_LIMITS.note} characters; empty: the trigger's words` },
    ],
  },
  end: { kind: "end", label: KIND_LABELS.end, icon: "flag", goesOut: false, about: "Ends the pass here: nothing after it in its lane is reached.", group: "stop", fields: [{ name: "label", takes: "its name" }] },
};

export const TRIGGER_KINDS: Record<TriggerKind, TriggerKindDef> = {
  topic_joined: {
    kind: "topic_joined",
    label: KIND_LABELS.topic_joined,
    icon: "user-plus",
    about: "Someone subscribes to, or confirms, a topic. Imports count only when include_imports is true.",
    cadence: "minute",
    fields: [
      { name: "topic_id", takes: "the topic they join", required: true },
      { name: "include_imports", takes: "true to count contacts an import subscribed (false by default)" },
    ],
  },
  form_signup: {
    kind: "form_signup",
    label: KIND_LABELS.form_signup,
    icon: "clipboard-list",
    about: "Someone signs up through one form: at once on a form that subscribes at sign-up (the default), once they confirm on a form that confirms by email.",
    cadence: "minute",
    fields: [{ name: "form_id", takes: "the form (list_forms)", required: true }],
  },
  matches: {
    kind: "matches",
    label: KIND_LABELS.matches,
    icon: "funnel",
    about: "Someone comes to match rules or a segment. at_start: enter lets in everyone who matches at the start; skip only those who come to match later.",
    cadence: "five_minutes",
    fields: [
      { name: "condition", takes: "{ kind: rules, rules } or { kind: segment, segment_id }", required: true },
      { name: "at_start", takes: "enter | skip (skip by default)" },
    ],
  },
  quiet: {
    kind: "quiet",
    label: KIND_LABELS.quiet,
    icon: "moon",
    about: "Once a day: readers sent at least min_sent emails in the last days days with no recorded open or click.",
    cadence: "daily",
    fields: [
      { name: "days", takes: `${JOURNEY_LIMITS.quietDays.min} to ${JOURNEY_LIMITS.quietDays.max} (${JOURNEY_LIMITS.quietDays.default} by default)` },
      { name: "min_sent", takes: `${JOURNEY_LIMITS.minSent.min} to ${JOURNEY_LIMITS.minSent.max} (${JOURNEY_LIMITS.minSent.default} by default)` },
      { name: "time", takes: "HH:MM in the journey's zone (09:00 by default)" },
      { name: "at_start", takes: "enter | skip (enter by default)" },
    ],
  },
  date: {
    kind: "date",
    label: KIND_LABELS.date,
    icon: "calendar-heart",
    about: "Once a year on a date's anniversary, at a time in the journey's zone: the day they were added, joined the topic, or an attribute (YYYY-MM-DD or MM-DD). 29 February falls on 28 February in other years.",
    cadence: "daily",
    fields: [
      { name: "date", takes: "added | joined_topic | attribute", required: true },
      { name: "attribute_key", takes: "the attribute holding the date, for attribute" },
      { name: "time", takes: "HH:MM (09:00 by default)" },
    ],
  },
  deal_stage: {
    kind: "deal_stage",
    label: KIND_LABELS.deal_stage,
    icon: "handshake",
    about:
      `A deal in Fennec reaches one of these stages (several, so a deal that skips one is still caught), seen by ${HEAD.name}'s ten-minute read of Fennec's deals: its main contact, or everyone on it, enters once per move. A test deal starts nothing, nor a move Fennec made more than two days before ${HEAD.name} saw it. Only while the link to Fennec is on, and only for a person who may see revenue.`,
    cadence: "five_minutes",
    fields: [
      { name: "stage_ids", takes: `the stages (list_fennec_stages), at most ${JOURNEY_LIMITS.dealStages}`, required: true },
      { name: "who", takes: "main (the deal's main contact, by default) | everyone on the deal" },
    ],
  },
  activity: {
    kind: "activity",
    label: KIND_LABELS.activity,
    icon: "mouse-pointer-click",
    about:
      `A known person does something ${HEAD.name} sees, as list_activity_kinds describes a match: views a page (only remembered, joined browsers), opens or clicks an email, signs up, asks for or downloads a guide, answers a survey. Only what happens from now on: activity brought in from the past starts nothing.`,
    cadence: "minute",
    fields: [{ name: "match", takes: "an activity match (list_activity_kinds)", required: true }],
  },
  score: {
    kind: "score",
    label: KIND_LABELS.score,
    icon: "gauge",
    about:
      "Someone's lead score reaches a threshold of the live rules (up), or falls below it (down), as they act or as points fade. A rescore after the rules change starts nothing. Reads the live rules, which a manager may change.",
    cadence: "minute",
    fields: [
      { name: "threshold_id", takes: "the threshold (get_scoring)", required: true },
      { name: "direction", takes: "up (reaches it, by default) | down (falls below it)" },
      { name: "score_key", takes: "main (by default) or an interest group's group_id" },
    ],
  },
  meeting_booked: {
    kind: "meeting_booked",
    label: KIND_LABELS.meeting_booked,
    icon: "calendar-check",
    about:
      `Someone books a meeting in Arctic through a booking link ${HEAD.name} gave them: the booking link in an email, a journey's email or an outreach email. They enter once per booking, when Arctic says it was made. A booking from a page's Book a time button names nobody, so it starts nothing. Needs the link to Arctic.`,
    cadence: "minute",
    fields: [],
  },
  call_wrapped: {
    kind: "call_wrapped",
    label: KIND_LABELS.call_wrapped,
    icon: "phone-call",
    about:
      "A call Cape made to someone from an outreach sequence's call step is wrapped up: they enter once per call, when Cape says what came of it. outcomes narrows it to calls that ended one of those ways (Cape's outcome keys, such as interested or left_voicemail); none named means any outcome. Needs the link to Cape.",
    cadence: "minute",
    fields: [{ name: "outcomes", takes: `Cape's outcome keys, at most ${JOURNEY_LIMITS.callOutcomes}; none for any outcome` }],
  },
  release_signed: {
    kind: "release_signed",
    label: KIND_LABELS.release_signed,
    icon: "file-pen-line",
    about:
      `Someone signs, in Corsac, the release ${HEAD.name} sent them for their words (a testimonial's): they enter once per release, when ${HEAD.name} reads that it is signed. A release whose author is not a contact here starts nothing. Needs the link to Corsac.`,
    cadence: "minute",
    fields: [],
  },
};

export const STEP_KIND_LIST: readonly StepKindDef[] = Object.values(STEP_KINDS);
export const TRIGGER_KIND_LIST: readonly TriggerKindDef[] = Object.values(TRIGGER_KINDS);
