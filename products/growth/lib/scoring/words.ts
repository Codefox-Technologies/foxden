import { formatDate } from "@codefox/shared/format/index.ts";
import { HEAD } from "@/lib/brand/head";
import { matchWords, type MatchNames } from "./activity/match";
import type { PointRule, Repeat, ScoreGroup, ScoreModel } from "./model";

/** Client-safe. */

export const RULES_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} changes the score rules.`,
  personOnly: "A person publishes score rules an agent asked for, never an agent.",
  what: "Give the whole model, or one rule (with remove: true to take it out).",
  noRule: "No rule of the draft has that id: get_scoring lists them.",
  noDraft: "There is no draft of the score rules: change them first.",
  revision: "The draft changed since you read it: read it again (get_scoring) and make your change on that.",
  rescore: "Rescore 0 (from now on), 7, 30, 90, 180 or 365 days.",
  changed: "This changed since it was asked for: look again.",
  noLongerWaiting: "Nothing waits to be published.",
  sayWhy: "Say why you are sending it back.",
  alreadyOff: "Scoring is already off.",
  fixFirst: (first: string) => `Put this right before publishing: ${first}`,
  gone: (rule: string, what: "form" | "guide" | "survey" | "topic" | "site" | "sequence") =>
    what === "site" ? `${rule}: it names a site that no longer remembers visitors.` : `${rule}: it names a ${what} that is archived or gone.`,
  noRememberingSite: "No site remembers visitors yet: a page rule gives nobody points until one does (Settings, Websites).",
} as const;

const OBJECT_WORD: Record<PointRule["match"]["kind"], string> = {
  email_open: "campaign",
  email_click: "link",
  signup: "form",
  form_answer: "form",
  guide: "guide",
  survey_answer: "survey",
  unsubscribed: "topic",
  page_view: "page",
  site_event: "event",
  outreach_reply: "sequence",
  outreach_click: "link",
};

export function repeatWords(repeat: Repeat, kind: PointRule["match"]["kind"]): string {
  switch (repeat.every) {
    case "once":
      return "once";
    case "once_per_object":
      return `once per ${OBJECT_WORD[kind]}`;
    case "day":
      return "at most once a day";
    case "time":
      return repeat.per_day === 1 ? "every time, at most once a day" : `every time, at most ${repeat.per_day} a day`;
  }
}

export const REPEAT_CHOICES = [
  { value: "once", label: "Once" },
  { value: "once_per_object", label: "Once per thing" },
  { value: "day", label: "Once a day" },
  { value: "time", label: "Every time" },
] as const;

export const signed = (n: number): string => (n > 0 ? `+${n}` : `${n}`);

export const THRESHOLD_TONE = { warm: "warning", hot: "accent" } as const;

const day = (s: string) => formatDate(`${s}T12:00:00Z`, { timeZone: "UTC" });

function ruleTail(rule: PointRule, groups: readonly ScoreGroup[]): string {
  const group = rule.group_id ? groups.find((g) => g.id === rule.group_id)?.name : null;
  const dates = rule.from && rule.until ? `, from ${day(rule.from)} to ${day(rule.until)}` : rule.from ? `, from ${day(rule.from)}` : rule.until ? `, until ${day(rule.until)}` : "";
  return `${repeatWords(rule.repeat, rule.match.kind)}${group ? `, also towards ${group}` : ""}${dates}`;
}

export function ruleWords(rule: PointRule, names: MatchNames, groups: readonly ScoreGroup[]): string {
  return `${matchWords(rule.match, names)}: ${signed(rule.points)}, ${ruleTail(rule, groups)}`;
}

export const fadeWords = (half: number | null): string => (half === null ? `Points never fade: a point lasts as long as ${HEAD.name} keeps what it was given for.` : `Points lose half their value every ${half} days.`);

export const fadeExample = (half: number): string => `+10 today is worth 5 in ${half} days and 2.5 in ${half * 2}.`;

export const ceilingWords = (ceiling: number | null): string => (ceiling === null ? "No ceiling." : `No score goes above ${ceiling.toLocaleString("en-GB")}.`);

export function modelLine(model: ScoreModel): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return [n(model.rules.length, "rule", "rules"), n(model.thresholds.length, "threshold", "thresholds"), model.half_life_days === null ? "no fading" : `fading by half every ${model.half_life_days} days`].join(", ");
}

export const PEOPLE_REFUSE = {
  off: "Scoring is off: points are given only while score rules are published.",
  objected: "They asked not to be scored: nothing is added to their score.",
  points: "Give from -100 to 100 points, not 0.",
  reason: "Say why, in up to 120 characters: Met at the Harrogate trade show, say.",
  group: "No interest group of the live rules has that id.",
  noContact: "No contact has that id: list_contacts gives them.",
  manage: `Only a person who can manage ${HEAD.name} records that someone asked not to be scored.`,
  onlyThem: "Only they can have their activity scored again, from their preferences page.",
} as const;

export const SCORE_COPY = {
  cardTitle: "Score",
  addPoints: "Add points",
  stop: "Stop scoring this person",
  stopConfirm: (name: string) =>
    `Stop scoring ${name}? Their points and scores are deleted at once, and nothing they do is scored from now on. Their activity stays. Only they can undo it, from their preferences page.`,
  noPoints: "Points come from what they do, under the published rules.",
  mostInterested: (group: string) => `Most interested in ${group}`,
  readerTitle: "How we score your activity",
  readerOn: "We give points for what you do with our emails, forms and website, to see who is most interested. You can stop it at any time.",
  readerStop: "Stop scoring my activity",
  readerStopped: "We no longer score your activity.",
  readerAgain: "Score my activity again",
} as const;

export function progressWords(p: { phase: "backfill" | "award" | "recompute"; days: number; done: number; total: number }): string {
  const of = `${p.done.toLocaleString("en-GB")} of ${p.total.toLocaleString("en-GB")}`;
  if (p.phase === "backfill") return "Reading what people did in the last 13 months";
  if (p.phase === "award") return `Scoring the last ${p.days} days: ${of} things people did`;
  return p.days ? `Scoring the last ${p.days} days: ${of} people` : `Working out everyone's score: ${of} people`;
}

export const SCORES_COPY = {
  /** The people the bar leaves out, so its parts and this add up to everyone. */
  noPoints: (none: number, everyone: number) =>
    `And ${none.toLocaleString("en-GB")} ${none === 1 ? "person has" : "people have"} no points yet: ${everyone.toLocaleString("en-GB")} people in all.`,
  title: "Scores",
  line: "Points for what people do, so the ones warming up come first. Each person's page explains theirs.",
  emptyTitle: "No point rules yet",
  emptyHint: "Scores tell you who is warming up, from what they do: pages they view, guides they download, emails they click.",
  setUp: "Set up scoring",
  notManager: `A person who can manage ${HEAD.place} sets up scoring.`,
  draftOf: (live: number) => `These rules are a draft. People are scored by version ${live} until it is published.`,
  notYet: "These rules are a draft. Nobody is scored until it is published.",
  /** What was given stays and fades. */
  off: "Scoring is off: nobody is given points. Scores already given stay until they fade.",
  /** Every score went. */
  offCleared: "Scoring is off: nobody is given points, and every score was cleared.",
  turnOff: "Turn scoring off",
  /** Turning off deletes every score, so the confirm says how many. */
  turnOffConfirm: (scores: number) =>
    `${scores === 0 ? "No one has a score yet. Nobody is given points" : `${scores === 1 ? "The only score is deleted" : `All ${scores.toLocaleString("en-GB")} scores are deleted`}, and nobody is given points`} from now on. A new version with no rules is published; your rules stay in its history.`,
} as const;

export const EDITOR_COPY = {
  rules: "Rules",
  addRule: "Add a rule",
  thresholds: "Thresholds",
  thresholdsLine: "A threshold names a score something can act on: a journey that starts when someone reaches it, a segment of the people over it.",
  fadeSwitch: "Points fade over time",
  ceilingSwitch: "Keep scores under a ceiling",
  groups: "Interest groups",
  groupsLine: "A second score kept beside the main one, for one interest (Cold storage, say). A rule can also count towards one.",
  fennecSwitch: "Show each person's score in Customers",
  fennecLine: "It is shown on their page there.",
  publish: "Publish",
  discard: "Discard draft",
  publishTitle: "Publish the score rules",
  working: "Working out what changes",
  rescoreLabel: "Score",
  fromNow: "From now on",
  published: (v: number) => `Version ${v} is live.`,
  asked: `Asked: it waits for a person who can manage ${HEAD.place}.`,
} as const;

export const ACTIVITY_COPY = {
  cardTitle: "Activity",
  older: "Older",
  newest: "Back to the newest",
  emptyHint: "What they do with your emails, forms and site shows here.",
  emptyFiltered: "Nothing of this kind.",
  emptyPoints: "Points come from what they do, under the published rules.",
  backfilled: "From before they were known: gives points, starts nothing.",
} as const;

export const ACTIVITY_FILTERS = [
  { value: "all", label: "Everything", kinds: [] },
  { value: "email", label: "Emails", kinds: ["email_open", "email_click", "unsubscribed"] },
  { value: "forms", label: "Forms and guides", kinds: ["signup", "form_answer", "guide"] },
  { value: "site", label: "Website", kinds: ["page_view", "site_event"] },
  { value: "points", label: "Points", kinds: [] },
  { value: "touches", label: "What brought them", kinds: [] },
] as const;
