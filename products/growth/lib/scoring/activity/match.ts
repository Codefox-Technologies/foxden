/**
 * One shape for a point rule, a journey trigger, a wait, a condition and a segment field, so a journey and a score
 * never read the same behaviour two ways. Client-safe: it imports nothing.
 */

export type TextOp = "is" | "starts_with" | "contains";
/** Compared lower case. */
export type TextTest = { op: TextOp; text: string };
export type AnswerTest = { op: "any" } | { op: "is" | "is_not" | "contains"; text: string } | { op: "one_of"; texts: string[] };
export type SurveyBand = "low" | "middle" | "high";

export type ActivityMatch =
  | { kind: "email_open"; campaign_id: string | null }
  | { kind: "email_click"; campaign_id: string | null; link: TextTest | null }
  | { kind: "signup"; form_id: string | null }
  | { kind: "form_answer"; form_id: string | null; guide_id: string | null; field: string; answer: AnswerTest }
  | { kind: "guide"; guide_id: string | null; did: "requested" | "downloaded" }
  | { kind: "survey_answer"; survey_id: string | null; band: SurveyBand | null }
  | { kind: "unsubscribed"; topic_id: string | null }
  | { kind: "page_view"; site_id: string | null; path: TextTest }
  | { kind: "site_event"; site_id: string | null; name: string; value: TextTest | null; source: "site" }
  // A human reply; or a tracked click that is not automatic.
  | { kind: "outreach_reply"; sequence_id: string | null; label: ReplyLabel | null }
  | { kind: "outreach_click"; sequence_id: string | null; link: TextTest | null };

/** As the Inbox sets them. */
export const REPLY_LABELS = ["interested", "not_now", "wrong_person", "left_alone", "other"] as const;
export type ReplyLabel = (typeof REPLY_LABELS)[number];
const LABEL_WORDS: Readonly<Record<ReplyLabel, string>> = { interested: "interested", not_now: "not now", wrong_person: "wrong person", left_alone: "left alone", other: "other" };

export type MatchKind = ActivityMatch["kind"];
export const MATCH_KINDS: readonly MatchKind[] = ["email_open", "email_click", "signup", "form_answer", "guide", "survey_answer", "unsubscribed", "page_view", "site_event", "outreach_reply", "outreach_click"];

export const MATCH_LIMITS = { text: 300, texts: 20, field: 300, eventName: 60 } as const;

export const MATCH_REFUSE = {
  shape: "Say what they do as an object with a kind: page_view, for example.",
  kind: `Say what they do: one of ${MATCH_KINDS.join(", ")}.`,
  points: "Points added by hand are not something a rule or a trigger can name: pick what they do.",
  id: (what: string, any: string) => `Name the ${what} by its id, or leave it out for ${any}.`,
  page: "A page test needs some text: /pricing, for example.",
  link: "A link test needs some text: /prices, for example, or leave it out for any link.",
  value: "A value test needs some text, or leave it out for any value.",
  op: "A text test is is, starts_with or contains.",
  tooLong: `A test's text is at most ${MATCH_LIMITS.text} characters.`,
  eventName: `A named event's name is letters, digits, dots, dashes and underscores, at most ${MATCH_LIMITS.eventName}.`,
  formOrGuide: "An answer names a form or a guide, not both.",
  field: "Name the field the answer is to: company_size, for example.",
  answer: "An answer test is any, is, is_not, contains (each with text) or one_of (with 1 to 20 texts).",
  did: "Say whether they asked for the guide (requested) or downloaded it (downloaded).",
  band: "A survey's band is low, middle or high, or leave it out for any answer.",
  source: "A named event comes from the site's script: its source is site.",
  label: `A reply's label is ${REPLY_LABELS.join(", ")}, or leave it out for any reply.`,
} as const;

type Refused = { error: string };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const ID = /^[A-Za-z0-9_]{1,40}$/;
const EVENT_NAME = /^[A-Za-z0-9._-]{1,60}$/;

function idOf(raw: unknown, what: string, any: string): string | null | Refused {
  if (raw === undefined || raw === null || raw === "") return null;
  return typeof raw === "string" && ID.test(raw) ? raw : { error: MATCH_REFUSE.id(what, any) };
}

function textOf(raw: unknown, empty: string): string | Refused {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { error: empty };
  if ([...text].length > MATCH_LIMITS.text) return { error: MATCH_REFUSE.tooLong };
  return text;
}

function textTest(raw: unknown, empty: string): TextTest | Refused {
  if (typeof raw === "string") {
    const text = textOf(raw, empty);
    return typeof text === "string" ? { op: "is", text } : text;
  }
  if (!isObj(raw)) return { error: empty };
  if (raw.op !== "is" && raw.op !== "starts_with" && raw.op !== "contains") return { error: MATCH_REFUSE.op };
  const text = textOf(raw.text, empty);
  return typeof text === "string" ? { op: raw.op, text } : text;
}

function answerTest(raw: unknown): AnswerTest | Refused {
  if (raw === undefined || raw === null) return { op: "any" };
  if (!isObj(raw)) return { error: MATCH_REFUSE.answer };
  if (raw.op === "any") return { op: "any" };
  if (raw.op === "is" || raw.op === "is_not" || raw.op === "contains") {
    const text = textOf(raw.text, MATCH_REFUSE.answer);
    return typeof text === "string" ? { op: raw.op, text } : text;
  }
  if (raw.op === "one_of") {
    if (!Array.isArray(raw.texts) || raw.texts.length < 1 || raw.texts.length > MATCH_LIMITS.texts) return { error: MATCH_REFUSE.answer };
    const texts: string[] = [];
    for (const t of raw.texts) {
      const text = textOf(t, MATCH_REFUSE.answer);
      if (typeof text !== "string") return text;
      if (!texts.some((x) => x.toLowerCase() === text.toLowerCase())) texts.push(text);
    }
    return { op: "one_of", texts };
  }
  return { error: MATCH_REFUSE.answer };
}

const bad = (v: unknown): v is Refused => isObj(v) && typeof v.error === "string";

export function readActivityMatch(input: unknown): ActivityMatch | Refused {
  if (!isObj(input)) return { error: MATCH_REFUSE.shape };
  const kind = input.kind;
  if (kind === "points") return { error: MATCH_REFUSE.points };
  switch (kind) {
    case "email_open": {
      const campaign_id = idOf(input.campaign_id, "campaign", "any email");
      return bad(campaign_id) ? campaign_id : { kind, campaign_id };
    }
    case "email_click": {
      const campaign_id = idOf(input.campaign_id, "campaign", "any email");
      if (bad(campaign_id)) return campaign_id;
      const link = input.link === undefined || input.link === null ? null : textTest(input.link, MATCH_REFUSE.link);
      return bad(link) ? link : { kind, campaign_id, link };
    }
    case "signup": {
      const form_id = idOf(input.form_id, "form", "any form");
      return bad(form_id) ? form_id : { kind, form_id };
    }
    case "form_answer": {
      const form_id = idOf(input.form_id, "form", "any form");
      if (bad(form_id)) return form_id;
      const guide_id = idOf(input.guide_id, "guide", "any guide");
      if (bad(guide_id)) return guide_id;
      if (form_id && guide_id) return { error: MATCH_REFUSE.formOrGuide };
      const field = typeof input.field === "string" ? input.field.trim() : "";
      if (!field || [...field].length > MATCH_LIMITS.field) return { error: MATCH_REFUSE.field };
      const answer = answerTest(input.answer);
      return bad(answer) ? answer : { kind, form_id, guide_id, field, answer };
    }
    case "guide": {
      const guide_id = idOf(input.guide_id, "guide", "any guide");
      if (bad(guide_id)) return guide_id;
      const did = input.did ?? "downloaded";
      if (did !== "requested" && did !== "downloaded") return { error: MATCH_REFUSE.did };
      return { kind, guide_id, did };
    }
    case "survey_answer": {
      const survey_id = idOf(input.survey_id, "survey", "any survey");
      if (bad(survey_id)) return survey_id;
      const band = input.band === undefined || input.band === null || input.band === "" ? null : input.band;
      if (band !== null && band !== "low" && band !== "middle" && band !== "high") return { error: MATCH_REFUSE.band };
      return { kind, survey_id, band };
    }
    case "unsubscribed": {
      const topic_id = idOf(input.topic_id, "topic", "any topic");
      return bad(topic_id) ? topic_id : { kind, topic_id };
    }
    case "page_view": {
      const site_id = idOf(input.site_id, "site", "any tracked site");
      if (bad(site_id)) return site_id;
      const path = textTest(input.path, MATCH_REFUSE.page);
      return bad(path) ? path : { kind, site_id, path };
    }
    case "site_event": {
      const site_id = idOf(input.site_id, "site", "any tracked site");
      if (bad(site_id)) return site_id;
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!EVENT_NAME.test(name)) return { error: MATCH_REFUSE.eventName };
      const value = input.value === undefined || input.value === null ? null : textTest(input.value, MATCH_REFUSE.value);
      if (bad(value)) return value;
      if (input.source !== undefined && input.source !== "site") return { error: MATCH_REFUSE.source };
      return { kind, site_id, name, value, source: "site" };
    }
    case "outreach_reply": {
      const sequence_id = idOf(input.sequence_id, "sequence", "any sequence");
      if (bad(sequence_id)) return sequence_id;
      const label = input.label === undefined || input.label === null || input.label === "" ? null : input.label;
      if (label !== null && !(REPLY_LABELS as readonly unknown[]).includes(label)) return { error: MATCH_REFUSE.label };
      return { kind, sequence_id, label: label as ReplyLabel | null };
    }
    case "outreach_click": {
      const sequence_id = idOf(input.sequence_id, "sequence", "any sequence");
      if (bad(sequence_id)) return sequence_id;
      const link = input.link === undefined || input.link === null ? null : textTest(input.link, MATCH_REFUSE.link);
      return bad(link) ? link : { kind, sequence_id, link };
    }
    default:
      return { error: MATCH_REFUSE.kind };
  }
}

/**
 * By id and, for a form's field, by `<form or guide id>:<field key>`. A name not given is said generically ("a
 * campaign"), never as an id.
 */
export type MatchNames = Readonly<Record<string, string | undefined>>;

const q = (s: string) => `"${s}"`;
const list = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

function textWords(t: TextTest, thing: { is: string; starts: string; contains: string }): string {
  return t.op === "is" ? `${thing.is} ${t.text}` : t.op === "starts_with" ? `${thing.starts} ${t.text}` : `${thing.contains} ${t.text}`;
}

function answerWords(a: AnswerTest): string {
  switch (a.op) {
    case "any":
      return "";
    case "is":
      return ` with ${a.text}`;
    case "is_not":
      return ` with anything but ${a.text}`;
    case "contains":
      return ` with something containing ${a.text}`;
    case "one_of":
      return ` with ${list(a.texts)}`;
  }
}

export function matchWords(m: ActivityMatch, names: MatchNames = {}): string {
  const name = (id: string | null, generic: string) => (id ? (names[id] ?? generic) : null);
  switch (m.kind) {
    case "email_open":
      return `Opens ${name(m.campaign_id, "an email") ?? "any email"}`;
    case "email_click": {
      const where = name(m.campaign_id, "an email") ?? "any email";
      return m.link ? `Clicks ${textWords(m.link, { is: "the link", starts: "a link starting with", contains: "a link containing" })} in ${where}` : `Clicks a link in ${where}`;
    }
    case "signup":
      return `Signs up on ${name(m.form_id, "a form") ?? "any form"}`;
    case "form_answer": {
      const holder = m.form_id ?? m.guide_id;
      const field = (holder ? names[`${holder}:${m.field}`] : undefined) ?? names[m.field] ?? m.field;
      const on = m.form_id ? ` on ${name(m.form_id, "a form")}` : m.guide_id ? ` on ${name(m.guide_id, "a guide")}` : "";
      return `Answers ${q(field)}${answerWords(m.answer)}${on}`;
    }
    case "guide": {
      const guide = name(m.guide_id, "a guide") ?? "any guide";
      return m.did === "requested" ? `Asks for ${guide}` : `Downloads ${guide}`;
    }
    case "survey_answer": {
      const survey = name(m.survey_id, "a survey") ?? "any survey";
      return m.band ? `Answers ${survey} with a ${m.band} score` : `Answers ${survey}`;
    }
    case "unsubscribed":
      return `Unsubscribes from ${name(m.topic_id, "a topic") ?? "any topic"}`;
    case "page_view": {
      const on = name(m.site_id, "a tracked site");
      return `Views ${textWords(m.path, { is: "the page", starts: "a page starting with", contains: "a page whose address contains" })}${on ? ` on ${on}` : ""}`;
    }
    case "site_event": {
      const on = name(m.site_id, "a tracked site");
      const value = m.value ? `, ${textWords(m.value, { is: "with the value", starts: "with a value starting with", contains: "with a value containing" })}` : "";
      return `Sends the site event ${m.name}${value}${on ? ` on ${on}` : ""}`;
    }
    case "outreach_reply": {
      const where = name(m.sequence_id, "a sequence") ?? "any outreach";
      return m.label ? `Replies to ${where}, labelled ${LABEL_WORDS[m.label]}` : `Replies to ${where}`;
    }
    case "outreach_click": {
      const where = name(m.sequence_id, "a sequence") ?? "any outreach";
      return m.link ? `Clicks ${textWords(m.link, { is: "the link", starts: "a link starting with", contains: "a link containing" })} in ${where}` : `Clicks a link in ${where}`;
    }
  }
}

export function matchRefs(m: ActivityMatch): Array<{ what: "campaign" | "form" | "guide" | "survey" | "topic" | "site" | "sequence"; id: string }> {
  const out: Array<{ what: "campaign" | "form" | "guide" | "survey" | "topic" | "site" | "sequence"; id: string }> = [];
  const add = (what: (typeof out)[number]["what"], id: string | null) => id && out.push({ what, id });
  switch (m.kind) {
    case "email_open":
    case "email_click":
      add("campaign", m.campaign_id);
      break;
    case "signup":
      add("form", m.form_id);
      break;
    case "form_answer":
      add("form", m.form_id);
      add("guide", m.guide_id);
      break;
    case "guide":
      add("guide", m.guide_id);
      break;
    case "survey_answer":
      add("survey", m.survey_id);
      break;
    case "unsubscribed":
      add("topic", m.topic_id);
      break;
    case "page_view":
    case "site_event":
      add("site", m.site_id);
      break;
    case "outreach_reply":
    case "outreach_click":
      add("sequence", m.sequence_id);
      break;
  }
  return out;
}
