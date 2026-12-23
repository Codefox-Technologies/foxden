import { describeRules } from "@/lib/audience/rules/tree";
import { HEAD } from "@/lib/brand/head";
import { callOutcomeWords } from "@/lib/outbound/words";
import { waitingWords } from "@/lib/outward/words";
import { matchWords } from "@/lib/scoring/activity/match";
import type { EnrolmentState, ExitReason, JourneyPauseReason, JourneyState } from "@/lib/db/schema/journeys";
import { lanesOf, places, type Condition, type FennecTaskStep, type FieldSet, type JourneyDefinition, type SendPart, type SplitLane, type SplitStep, type Step, type Trigger, type WaitForStep, type WaitStep, type WebhookStep, type Weekday } from "./definition";

/** Client-safe. */

export const DEALS_KEPT_JOURNEY = `A condition on Fennec's deals, or a deal-stage trigger, stays exactly as it was set and where it is: only people who can manage ${HEAD.name} change it. The other steps are yours to change.`;

export const DEALS_COUNT = "A manager sees this count: who it lets in is read from Fennec's deals.";

/** Whether a condition names a field that reads Fennec's deals, as the editor asks before it draws one to change. */
export function namesDeals(c: Condition): boolean {
  const walk = (v: unknown): boolean =>
    Array.isArray(v) ? v.some(walk) : v !== null && typeof v === "object" ? ((v as { field?: unknown }).field === "fennec_lifecycle" || (v as { field?: unknown }).field === "fennec_deal_stage" || Object.values(v).some(walk)) : false;
  return c.kind === "rules" && walk(c.rules);
}

export interface Names {
  ref(id: string): string;
  topic(id: string | null): string;
  form(id: string | null): string;
  segment(id: string): string;
  step(id: string): string;
  member(id: string): string;
  /** A destination a Webhook step posts to, by its name; its host, or null when it is not known. */
  destination(id: string | null): string;
  destinationHost(id: string | null): string | null;
  sequence(id: string | null): string;
  /** How many a day that sequence may enrol (its `daily_new`), or null where it is not looked up. */
  sequenceDaily?(id: string | null): number | null;
  zone: string;
}

export function plainNames(def: Pick<JourneyDefinition, "time_zone" | "steps">, known: Partial<Record<string, string>> = {}): Names {
  const labels = new Map<string, string>();
  const walk = (list: Step[]) => {
    for (const s of list) {
      labels.set(s.id, s.label);
      for (const [, lane] of lanesOf(s)) walk(lane);
    }
  };
  walk(def.steps);
  return {
    ref: (id) => known[id] ?? id,
    topic: (id) => (id ? (known[id] ?? "a topic") : "a topic not chosen yet"),
    form: (id) => (id ? (known[id] ?? "a form") : "a form not chosen yet"),
    segment: (id) => known[id] ?? "a segment",
    step: (id) => labels.get(id) ?? "an email that is no longer in the journey",
    member: (id) => known[id] ?? "a member",
    destination: (id) => (id ? (known[id] ?? "a destination") : "nowhere yet"),
    destinationHost: () => null,
    sequence: (id) => (id ? (known[id] ?? "a sequence") : "not chosen yet"),
    zone: def.time_zone,
  };
}

const lowerFirst = (s: string): string => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

export const WEEKDAY_WORDS: Record<Weekday, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

export function orList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const emailWords = (c: Extract<Condition, { kind: "email" }>, names: Names): string => (c.step_id ? names.step(c.step_id) : "any email in this journey");

export function conditionWords(c: Condition, names: Names): string {
  if (c.kind === "rules") return lowerFirst(describeRules(c.rules, (id) => names.ref(id)));
  if (c.kind === "segment") return `they are in the segment ${c.frozen?.name ?? names.segment(c.segment_id)}`;
  if (c.kind === "activity") {
    const since = c.since === "entered" ? "since they entered" : c.since === "step" ? "since they reached this step" : `in the last ${plural(c.since.days, "day")}`;
    return `${theyDid(matchWords(c.match, matchNames(names)), true)} ${since}`;
  }
  if (c.did === "opened") return `they have a recorded open of ${emailWords(c, names)}`;
  if (c.did === "clicked") return `they clicked in ${emailWords(c, names)} (not counting likely mail scanners)`;
  return `they clicked link ${c.link_position ?? 1} in ${emailWords(c, names)} (not counting likely mail scanners)`;
}

/** Never "did not open", only "No recorded open". */
export function laneWords(c: Condition): { yes: string; no: string } {
  if (c.kind === "email" && c.did === "opened") return { yes: "Has a recorded open", no: "No recorded open" };
  if (c.kind === "email") return { yes: "Clicked", no: "No click recorded" };
  return { yes: "Yes", no: "No" };
}

export function theyDid(said: string, past = false): string {
  const [first = "", ...rest] = said.split(" ");
  const base = first.toLowerCase().replace(/s$/, "");
  const verb = past ? (base === "send" ? "sent" : base.endsWith("e") ? `${base}d` : `${base}ed`) : base;
  return ["they", verb, ...rest].join(" ");
}

export function waitForWords(s: Pick<WaitForStep, "until" | "within">, names: Pick<Names, "ref">): string {
  const what =
    s.until.kind === "activity"
      ? theyDid(matchWords(s.until.match, matchNames(names)))
      : `their ${scoreWords(s.until.score_key, names)} reaches ${s.until.threshold_id ? names.ref(s.until.threshold_id) : "a threshold not chosen yet"}`;
  return `Wait until ${what}, at most ${plural(s.within.amount, UNIT_WORDS[s.within.unit])}`;
}
export const waitForLanes = (s: Pick<WaitForStep, "within" | "until">): { yes: string; no: string } => ({
  yes: s.until.kind === "score" ? "Reached it" : "Did it",
  no: `Not within ${plural(s.within.amount, UNIT_WORDS[s.within.unit])}`,
});

export const pathWords = (lane: Pick<SplitLane, "label" | "share">): string => `${lane.label}, ${lane.share}%`;

const PART_WORDS: Record<SendPart, string> = { email: "email", name: "name", company: "company", tags: "tags", fennec_id: "Fennec's id" };

export function sendWords(s: Pick<WebhookStep, "send" | "attribute_keys">): string {
  const parts = [...s.send.map((p) => PART_WORDS[p]), ...s.attribute_keys];
  return parts.length ? andList(parts) : "who reached it";
}

export function fieldWords(key: string, set: FieldSet): string {
  if (set.to === "text") return `Set ${key} to "${set.value}"`;
  if (set.to === "today") return `Set ${key} to today's date`;
  return `Clear ${key}`;
}

export const attributeName = (key: string): string => key.replace(/[_-]+/g, " ").trim() || key;

/** The tools keep `fieldWords`, with the key they set. */
export function fieldScreenWords(key: string, set: FieldSet): string {
  const field = `the ${attributeName(key)} field`;
  if (set.to === "text") return `Set ${field} to "${set.value}"`;
  if (set.to === "today") return `Set ${field} to today's date`;
  return `Clear ${field}`;
}

export const TASK_FIELD_WORDS: Readonly<Record<string, string>> = {
  first_name: "Their first name",
  last_name: "Their last name",
  email: "Their email address",
  company: "Their company",
  journey: "The journey's name",
};
export const TASK_FIELD = /\{(first_name|last_name|email|company|journey)\}/g;

/** No stored key, no braces. */
export function stepScreenText(step: Step, names: Names): string {
  if (step.kind === "field") return fieldScreenWords(step.attribute_key, step.set);
  const words = stepWords(step, names);
  return step.kind === "fennec_task" ? words.replace(TASK_FIELD, (_, k: string) => lowerFirst(TASK_FIELD_WORDS[k]!)) : words;
}

export const splitWords = (s: Pick<SplitStep, "lanes">): string => `Split: ${s.lanes[0].share}% ${s.lanes[0].label}, ${s.lanes[1].share}% ${s.lanes[1].label}`;

const atTime = (time: string, names: Names): string => `${time} (${names.zone})`;

export function taskFor(s: Pick<FennecTaskStep, "assign" | "due_business_days">, names: Pick<Names, "member">): string {
  const who = s.assign.to === "member" && s.assign.member_id ? names.member(s.assign.member_id) : "the deal's owner";
  const due = s.due_business_days === 0 ? "by today's close" : s.due_business_days === 1 ? "the next business day" : `in ${s.due_business_days} business days`;
  return `for ${who}, due ${due}`;
}

export function triggerWords(t: Trigger, names: Names): string {
  switch (t.kind) {
    case "topic_joined":
      return `Starts when someone joins ${names.topic(t.topic_id)}, ${t.include_imports ? "imports included" : "not counting imports"}`;
    case "form_signup":
      return `Starts when someone signs up through ${names.form(t.form_id)} (on a form that confirms by email, once they confirm)`;
    case "matches":
      return `Starts when someone comes to match: ${conditionWords(t.condition, names)}; ${t.at_start === "enter" ? "everyone who matches when it starts enters too" : "people who match when it starts do not enter"}`;
    case "quiet":
      return `Starts at ${atTime(t.time, names)} for readers sent at least ${plural(t.min_sent, "email")} in the last ${t.days} days with no recorded open or click`;
    case "date": {
      const what = t.date === "added" ? "the day they were added" : t.date === "joined_topic" ? "the day they joined the journey's topic" : `their ${t.attribute_key ?? "date"}`;
      return `Starts at ${atTime(t.time, names)} on the anniversary of ${what}`;
    }
    case "deal_stage":
      return `Starts when a deal in Fennec reaches ${t.stage_ids.length ? orList(t.stage_ids.map((id) => names.ref(id))) : "a stage not chosen yet"}, for ${t.who === "everyone" ? "everyone on the deal" : "its main contact"}`;
    case "activity":
      return `Starts when someone ${lowerFirst(matchWords(t.match, matchNames(names)))}`;
    case "score":
      return `Starts when someone's ${scoreWords(t.score_key, names)} ${t.direction === "up" ? "reaches" : "falls below"} ${t.threshold_id ? names.ref(t.threshold_id) : "a threshold not chosen yet"}`;
    case "meeting_booked":
      return "Starts when someone books a meeting in Arctic through a booking link in an email";
    case "call_wrapped":
      return `Starts when a call with someone is wrapped up in Cape${t.outcomes.length ? ` as ${orList(t.outcomes.map(callOutcomeWords))}` : ", whatever came of it"}`;
    case "release_signed":
      return "Starts when someone signs the release for their words in Corsac";
  }
}

export const matchNames = (names: Pick<Names, "ref">): Record<string, string | undefined> =>
  new Proxy({} as Record<string, string | undefined>, {
    get: (_t, id) => {
      if (typeof id !== "string") return undefined;
      const name = names.ref(id);
      return name && name !== id ? name : undefined;
    },
  });
const scoreWords = (key: string, names: Pick<Names, "ref">) => (key === "main" ? "score" : `${names.ref(key)} score`);

const UNIT_WORDS = { hours: "hour", days: "day", weeks: "week" } as const;

export function waitWords(s: Pick<WaitStep, "for" | "until">, names: Pick<Names, "zone">): string {
  if (s.for) return `Wait ${plural(s.for.amount, UNIT_WORDS[s.for.unit])}`;
  if (s.until) {
    const days = s.until.days.length === 7 ? "the next day" : s.until.days.join() === "mon,tue,wed,thu,fri" ? "the next weekday" : orList(s.until.days.map((d) => WEEKDAY_WORDS[d]));
    return `Wait until ${days}, ${s.until.time} (${names.zone})`;
  }
  return "Wait (how long is not set yet)";
}

export function stepWords(s: Step, names: Names): string {
  switch (s.kind) {
    case "email":
      return s.subject ? `Send “${s.subject}”` : `Send ${s.label}: no subject yet`;
    case "wait":
      return waitWords(s, names);
    case "branch":
      return `If ${conditionWords(s.condition, names)}`;
    case "wait_for":
      return waitForWords(s, names);
    case "split":
      return splitWords(s);
    case "tag":
      return s.remove ? `Take the ${s.tags.length === 1 ? "tag" : "tags"} ${andList(s.tags)} off` : `Tag ${andList(s.tags)}`;
    case "topic_off":
      return `Take off ${andList(s.topic_ids.map((id) => names.topic(id)))}`;
    case "topic_on":
      return `Put on ${andList(s.topic_ids.map((id) => names.topic(id)))} as an existing customer`;
    case "field":
      return fieldWords(s.attribute_key, s.set);
    case "notify":
      return `Tell ${andList(s.member_ids.map((id) => names.member(id)))}`;
    case "fennec_task":
      return `Task in Fennec ${taskFor(s, names)}: "${s.title || "no title yet"}"`;
    case "webhook":
      return `Webhook to ${names.destination(s.destination_id)}: ${sendWords(s)}`;
    case "outreach":
      return `Add to the outreach sequence ${names.sequence(s.sequence_id)}`;
    case "end":
      return "End here";
  }
}

/** The tools keep the keys; `screen` says fields in words. What leaves or changes is read before a person releases it. */
export function describeEffects(def: Pick<JourneyDefinition, "steps" | "trigger" | "time_zone">, names: Names, screen = false): string[] {
  const out: string[] = [];
  const add = (line: string) => {
    if (!out.includes(line)) out.push(line);
  };
  for (const { step: s } of places(def)) {
    switch (s.kind) {
      // An email let past the frequency cap is decided at release: the person who releases reads it here.
      case "email":
        if (s.past_cap) add(`"${s.label}" goes even to people at the frequency cap`);
        break;
      case "split":
        add(`Splits people ${s.lanes[0].share}% ${s.lanes[0].label}, ${s.lanes[1].share}% ${s.lanes[1].label}, the same path for a person every time`);
        break;
      case "tag":
        add(s.remove ? `Takes the ${s.tags.length === 1 ? "tag" : "tags"} ${andList(s.tags)} off people` : `Tags people ${andList(s.tags)}`);
        break;
      case "topic_off":
        add(`Takes people off ${andList(s.topic_ids.map((id) => names.topic(id)))}, recorded in their consent as this journey's doing`);
        break;
      case "topic_on":
        add(`Puts people on ${andList(s.topic_ids.map((id) => names.topic(id)))} as existing customers, recorded in their consent as this journey's doing; never anyone who left it or is on the do-not-mail list`);
        break;
      case "field": {
        const field = screen ? `the ${attributeName(s.attribute_key)} field` : s.attribute_key;
        add(s.set.to === "text" ? `Sets ${field} to "${s.set.value}"` : s.set.to === "today" ? `Sets ${field} to the day they reach it` : `Clears ${field}`);
        break;
      }
      case "notify":
        add(`Tells ${andList(s.member_ids.map((id) => names.member(id)))} in the bell`);
        break;
      case "fennec_task":
        add(`Makes a task in Fennec on each person, ${taskFor(s, names)}: "${screen ? s.title.replace(TASK_FIELD, (_, k: string) => lowerFirst(TASK_FIELD_WORDS[k]!)) : s.title}"`);
        break;
      // The words it mails as each entrant's {{reason}} and how many a day the sequence may enrol are read before the
      // release.
      case "outreach": {
        const daily = names.sequenceDaily?.(s.sequence_id) ?? null;
        const reason = s.reason.trim() ? `with the reason "${s.reason.trim()}"` : `with the trigger's words as the reason: "${triggerWords(def.trigger, plainNames(def))}"`;
        add(`Adds them to the outreach sequence ${names.sequence(s.sequence_id)}, ${daily === null ? "within its daily limit" : `at most ${daily} a day`}, as its own rules let them in, ${reason}`);
        break;
      }
      case "webhook": {
        const host = names.destinationHost(s.destination_id);
        add(`Sends each person's ${s.send.length || s.attribute_keys.length ? sendWords(s) : `${HEAD.name} id`} to ${names.destination(s.destination_id)}${host ? ` (${host})` : ""}, signed`);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

export function exitWords(def: JourneyDefinition, names: Names): string[] {
  const out: string[] = [];
  if (def.exit.on_goal && def.goal) out.push("They leave when they reach the goal.");
  if (def.exit.on_stop_matching) out.push("They leave when they no longer match.");
  if (def.exit.when) out.push(`They leave when ${conditionWords(def.exit.when, names)}.`);
  out.push("They leave at the end of the path, or as soon as they can no longer be mailed on its topic.");
  return out;
}

export function goalWords(def: JourneyDefinition, names: Names): string | null {
  if (!def.goal) return null;
  const c = conditionWords(def.goal.condition, names);
  return `Goal: ${c}, within ${plural(def.goal.within_days, "day")} of entering`;
}

export function entryWords(def: JourneyDefinition): string[] {
  const out = [`At most ${def.entry.daily_limit.toLocaleString("en-GB")} people enter a day (UTC); more wait for a person to let them in.`];
  if (def.trigger.kind === "date") out.push("An anniversary comes once a year.");
  else if (def.entry.reentry === "never") out.push("Each person goes through once.");
  else {
    const condition = def.trigger.kind === "matches" || def.trigger.kind === "quiet";
    out.push(`A person may go through again ${plural(def.entry.reentry_after_days, "day")} after their last pass ended${condition ? ", once they stopped matching in between" : ""}.`);
  }
  return out;
}

export function journeyConsentWords(evidence: Readonly<Record<string, unknown>>): string {
  const name = typeof evidence.journey === "string" ? evidence.journey : "a journey";
  const where = [typeof evidence.version === "number" ? `version ${evidence.version}` : null, typeof evidence.step === "string" ? `step "${evidence.step}"` : null].filter(Boolean);
  return `by the journey ${name}${where.length ? ` (${where.join(", ")})` : ""}`;
}

export const ACTION_SKIP_WORDS: Readonly<Record<string, string>> = {
  tags_full: "They hold the most tags a contact may",
  attributes_full: "They hold the most attributes a contact may",
  member_gone: `Nobody it tells uses ${HEAD.place} any more`,
  contact_gone: "The contact is no longer here",
  not_in_fennec: "They are not in Customers",
  left_topic: "They left the topic: their own no stands",
  do_not_mail: "They are on the do-not-mail list",
  was_on_do_not_mail: "They were on the do-not-mail list, and no manager took them off it by hand",
  topics_off_only: "Journeys may only take people off topics here",
  topic_asked_only: "The topic mails only people who asked, so they were not put on it",
  destination_off: "Its destination was turned off or removed",
  journey_archived: "The journey was archived first",
  dropped: "Its destination was failing for a day, so it was not sent",
  post_failed: "Its destination refused it",
  fennec_refused: "It was refused in Customers for a day, so the task was not made",
  no_sequence: "The outreach sequence is not running (a draft, archived or gone)",
  sequence_paused: "The outreach sequence is paused",
  in_another_sequence: "They are already in an outreach sequence",
  left_this_sequence: "They left that outreach sequence by their own act (a reply, a stop, a booking), so it never takes them again",
  left_out: "The sequence's own rules leave them out",
  no_publisher: `Nobody who released the journey uses ${HEAD.place} any more`,
  no_address: "They have no email address for the sequence's email",
  address_invalid: "Their address is not an email address",
  address_no_mx: "Their address's domain cannot receive mail",
  address_throwaway: "Their address is a throwaway one",
  address_fennec_invalid: "Their address is marked in Customers as not working",
  said_no: "They said no to outreach",
  fennec_stale: "Their details from Customers were out of date, so the sequence did not take them",
  blocked_company: "Their company is one nobody is to reach",
  in_deal: "They are a customer or have an open deal, and the sequence's fit leaves them out",
  already_in_sequence: "They are already in that sequence",
  rule_refused: "The outreach rule where they are does not allow it",
  reason_needed: "A cold message needs a reason to write, and there was none",
  no_mailbox: "No mailbox in the sequence can send",
  postal_missing: "The outreach rule asks for the company's postal address, and it is not set",
};

export function actionDeed(step: Step, outcome: string | null, detail: string | null, names: Names): string {
  if (outcome === "skipped") return `Passed over at "${step.label}": ${(ACTION_SKIP_WORDS[detail ?? ""] ?? "nothing to do").toLowerCase()}`;
  if (outcome === "failed") return `"${step.label}" failed`;
  if (outcome === "unchanged") return `"${step.label}": they had it already`;
  switch (step.kind) {
    case "split":
      return `Took ${outcome === "lane_b" ? step.lanes[1].label : step.lanes[0].label} at "${step.label}"`;
    case "tag":
      return step.remove ? `Took the ${step.tags.length === 1 ? "tag" : "tags"} ${andList(step.tags)} off` : `Tagged ${andList(step.tags)}`;
    case "topic_off":
      return `Taken off ${andList(step.topic_ids.map((id) => names.topic(id)))}`;
    case "topic_on":
      return `Put on ${andList(step.topic_ids.map((id) => names.topic(id)))} as an existing customer`;
    case "field":
      return step.set.to === "clear" ? `Cleared ${step.attribute_key}` : step.set.to === "today" ? `Set ${step.attribute_key} to the day they reached it` : `Set ${step.attribute_key} to "${step.set.value}"`;
    case "notify":
      return `Told ${andList(step.member_ids.map((id) => names.member(id)))}`;
    case "fennec_task":
      return outcome === "queued" ? `A task waiting to be sent to Fennec, "${step.title}"` : `A task made in Fennec, "${step.title}"`;
    case "webhook":
      return outcome === "queued" ? `Waiting to be sent to ${names.destination(step.destination_id)}` : `Sent to ${names.destination(step.destination_id)}`;
    case "outreach":
      return outcome === "queued" ? `Waiting for a place in the outreach sequence ${names.sequence(step.sequence_id)}` : `Added to the outreach sequence ${names.sequence(step.sequence_id)}`;
    default:
      return `Passed "${step.label}"`;
  }
}

export const PAUSE_WORDS: Record<JourneyPauseReason, string> = {
  person: "paused by a person",
  bounces: "too many of its emails bounced",
  complaints: "too many of its emails were marked as spam",
  provider: "the mail service refused it",
  domain: "its sending domain stopped passing its checks",
  mail_off: "no mail service is set up",
  blocked: "something it needs is missing",
};

export const STATE_COPY: Record<JourneyState, { label: string; tone: "neutral" | "success" | "warning" | "danger" | "info" }> = {
  draft: { label: "Draft", tone: "neutral" },
  live: { label: "Live", tone: "success" },
  paused: { label: "Paused", tone: "warning" },
  archived: { label: "Archived", tone: "neutral" },
};

export function stateChip(j: { state: JourneyState; pauseReason: JourneyPauseReason | null; waiting: boolean }): { label: string; tone: "neutral" | "success" | "warning" | "danger" | "info" } {
  if (j.waiting && j.state !== "archived") return { label: waitingWords(false), tone: "info" };
  if (j.state === "paused" && j.pauseReason && j.pauseReason !== "person") return { label: `Paused: ${PAUSE_WORDS[j.pauseReason]}`, tone: "danger" };
  return STATE_COPY[j.state];
}

export const EXIT_COPY: Record<ExitReason, string> = {
  finished: "Finished",
  not_mailable: "Can no longer be mailed",
  erased: "Erased",
  exit_rule: "Met the rule to leave",
  goal: "Reached the goal",
  stopped_matching: "No longer matched",
  removed: "Taken out by a person",
  left_out: "Left out while waiting to enter",
  journey_archived: "The journey was archived",
  matched_before_start: "Matched before it started",
};

export const ENROLMENT_COPY: Record<EnrolmentState, string> = { held: "Waiting to enter", active: "In it now", done: "Finished", left: "Left" };

export const KIND_LABELS = {
  email: "Email",
  wait: "Wait",
  wait_for: "Wait until",
  branch: "If / else",
  split: "Split",
  tag: "Tag",
  topic_off: "Take off a topic",
  topic_on: "Put on a topic",
  field: "Set a field",
  notify: "Tell a member",
  fennec_task: "Task in Fennec",
  webhook: "Webhook",
  outreach: "Add to outreach",
  end: "End",
  topic_joined: "Joins a topic",
  form_signup: "Signs up through a form",
  matches: "Comes to match rules or a segment",
  quiet: "Goes quiet",
  date: "A date comes round",
  deal_stage: "A deal reaches a stage",
  activity: "Someone does something",
  score: "A score crosses a threshold",
  meeting_booked: "Books a meeting in Arctic",
  call_wrapped: "A call with them is wrapped up in Cape",
  release_signed: "Signs a release in Corsac",
} as const;

export const JOURNEY_REFUSE = {
  letInHowMany: "Say how many to let in (the number the page shows), or pick them on the people list.",
  notFound: "No journey has that id: list_journeys names them.",
  noTopic: "No topic has that id: list_topics, or the Topics page, names them.",
  noSender: "There is no sender to send from. Add one on Settings, Sending.",
  archived: "This journey is archived and cannot be changed.",
  stale: "This draft changed since you opened it. Look at it again.",
  topicFixed: "A journey's topic is set when it starts. Duplicate it to send on another topic.",
  waiting: "This change is waiting for a person: it can be edited again once they release it or send it back.",
  noEmailStep: "No email step has that id in this journey's draft.",
  noSplitStep: "No split step has that id in this journey's draft: get_journey names its steps.",
  badPath: "path is a or b: the path to keep.",
  noDraft: "There is no change to discard.",
  draftWaiting: `This change is waiting for a person: a person who can manage ${HEAD.name} sends it back first.`,
  neverStarted: "A journey that never started is its draft: archive it instead.",
  release: `Only a person who can manage ${HEAD.name} can start a journey or publish a change to one.`,
  changed: "This journey changed since you opened it. Look at it again.",
  cohort: (seen: number, now: number) => `More people would enter now than when you looked (${seen.toLocaleString("en-GB")} then, ${now.toLocaleString("en-GB")} now). Look at it again.`,
  releaseWaiting: `Only a person who can manage ${HEAD.name}, on the journey's page, lets a journey an agent or an assistant asked for go.`,
  sendBackEmpty: "Say why, so whoever asked can put it right.",
  sendBackLong: "Keep the reason under 500 characters.",
  noteLong: "Keep the note under 1,000 characters.",
  notWaiting: "Nothing about this journey waits for a person.",
  pauseOnly: "Only a live journey can be paused.",
  resumeHold:
    "While sends asked for through a tool wait for a person, a person resumes a journey on its page: it lets mail go to everyone who entered while it was paused.",
  resume: `Only a person who can manage ${HEAD.name} can resume a journey.`,
  resumeOnly: "Only a paused journey can be resumed.",
  /** A quote of someone no longer kept was taken out of the live version: a person publishes. */
  resumeChanged: "Its live emails changed after they were published (a quote of someone who is no longer kept was taken out). Publish the draft without it to go on.",
  archive: `Only a person who can manage ${HEAD.name} can archive a journey that has started.`,
  archivedAlready: "It is archived already.",
  pickContacts: "Pick at least one contact.",
  tooMany: "At most 1,000 contacts at once.",
  nobodyHeld: "Nobody is waiting to enter this journey.",
  letIn: `Only a person who can manage ${HEAD.name}, on the journey's page, lets in more people than its daily limit.`,
  notStarted: "It has not started yet: start it first.",
  started: "It has started already: publish a change instead.",
  notStartedPublish: "It has not started yet: start it, and its draft goes live.",
  nameEmpty: "Give the journey a name: only your team sees it.",
  nameLong: "Keep the name under 120 characters.",
  descriptionLong: "Keep the description under 500 characters.",
  badStarter: "There is no starter by that name: welcome, tag_drip, win_back, sunset, deal_stage, anniversary or blank.",
  badZone: "That is not a time zone this server knows: use a name such as Europe/London.",
  carrier: (name: string) => `This email is part of the journey ${name}: pause, resume or archive the journey on its page.`,
} as const;

export const JOURNEY_COPY = {
  untitled: "Untitled journey",
  keepsSender: "Each email keeps its sender, reply-to address and the company's footer as they are when the first person reaches it; a later change to them reaches only an email nobody has reached yet.",
  listIntro: "Emails that go by themselves, one contact at a time, when something happens.",
  emptyTitle: "No journeys yet",
  emptyHint:
    "A journey sends a short series by itself: a welcome when someone subscribes, a follow-up after a tag, a word to readers who went quiet, a note on an anniversary.",
  noTopic: "Make a topic first: every journey's email goes out on one.",
  managerStarts: `A person who can manage ${HEAD.place} starts it.`,
  waitingForManager: `Waiting for a person who can manage ${HEAD.place}.`,
  opensCaveat: "Opens are counted at least: some mail apps open every email, and some never report one.",
  nobodyYet: "Nobody has reached this step yet.",
  memberGone: `someone who no longer uses ${HEAD.name}`,
  nobodyIn: "Nobody is in this journey yet.",
  domain: (domain: string) =>
    `A journey keeps sending for as long as it is live, so its sender's domain must pass its checks. Add the records Settings, Sending shows for ${domain}, check it again, then start it.`,
  segmentChanged: (name: string) => `${name} changed since this journey was published. Publish again to use its rules as they are now.`,
  topicHeld: (journey: string, topic: string) => `${journey} goes out on ${topic}. Pause it first: a person resumes it once they have looked at who it reaches now.`,
  topicArchiveHeld: (journey: string, topic: string) => `${journey} goes out on ${topic}. Archive the journey first.`,
  held: (n: number, limit: number) =>
    `${n === 1 ? "1 person waits" : `${n.toLocaleString("en-GB")} people wait`} to enter: more than the daily limit of ${limit.toLocaleString("en-GB")}.`,
} as const;

export const JOURNEY_QUOTE_PAUSED = "A quote of someone who is no longer kept was taken out of its live emails. Publish the draft without it to go on.";
