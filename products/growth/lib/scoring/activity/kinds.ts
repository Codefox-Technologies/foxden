import type { IconName } from "@/packages/brand/react/icons";
import { HEAD } from "@/lib/brand/head";
import type { ActivityKind } from "@/lib/db/schema/scoring";
import type { ActivityMatch, MatchKind } from "./match";

/** Client-safe. */

export type KindGroup = "email" | "forms" | "website" | "surveys" | "outreach";
export const KIND_GROUPS: ReadonlyArray<{ id: KindGroup; label: string }> = [
  { id: "email", label: "Email" },
  { id: "forms", label: "Forms and guides" },
  { id: "website", label: "Website" },
  { id: "surveys", label: "Surveys and topics" },
  { id: "outreach", label: "Outreach" },
];

export interface ActivityKindDef {
  kind: MatchKind;
  label: string;
  done: string;
  icon: IconName;
  group: KindGroup;
  from: string;
  fields: ReadonlyArray<{ name: string; says: string }>;
  example: ActivityMatch;
  needs?: "remembering_site" | "site_events";
}

const ANY = (what: string) => `the ${what}'s id, or null for any`;
const TEXT_TEST = "{ op: is | starts_with | contains, text }, compared lower case";

export const ACTIVITY_KINDS: readonly ActivityKindDef[] = [
  {
    kind: "email_open",
    label: "Opens an email",
    done: "Opened",
    icon: "mail",
    group: "email",
    from: "The first open of each email by each person. Opens a mail app makes by itself are left out.",
    fields: [{ name: "campaign_id", says: ANY("campaign") }],
    example: { kind: "email_open", campaign_id: null },
  },
  {
    kind: "email_click",
    label: "Clicks a link in an email",
    done: "Clicked",
    icon: "mouse-pointer-click",
    group: "email",
    from: "The first click on each link of each email by each person. Clicks a mail scanner makes are left out.",
    fields: [
      { name: "campaign_id", says: ANY("campaign") },
      { name: "link", says: `a test on the link's address (host and path): ${TEXT_TEST}; or null for any link` },
    ],
    example: { kind: "email_click", campaign_id: null, link: { op: "contains", text: "/prices" } },
  },
  {
    kind: "signup",
    label: "Signs up on a form",
    done: "Signed up",
    icon: "user-plus",
    group: "forms",
    from: `A sign-up on a ${HEAD.name} form, once it is confirmed.`,
    fields: [{ name: "form_id", says: ANY("form") }],
    example: { kind: "signup", form_id: null },
  },
  {
    kind: "form_answer",
    label: "Answers a question on a form",
    done: "Answered",
    icon: "text-cursor-input",
    group: "forms",
    from: "Each field a person answered on a confirmed sign-up or a guide's request.",
    fields: [
      { name: "form_id", says: ANY("form") },
      { name: "guide_id", says: "or the guide's id (never both)" },
      { name: "field", says: "the field's key, as the form asks it" },
      { name: "answer", says: "{ op: any } or { op: is | is_not | contains, text } or { op: one_of, texts }" },
    ],
    example: { kind: "form_answer", form_id: null, guide_id: null, field: "company_size", answer: { op: "one_of", texts: ["50 to 249", "250 or more"] } },
  },
  {
    kind: "guide",
    label: "Asks for or downloads a guide",
    done: "Guide",
    icon: "book-open",
    group: "forms",
    from: "A request for a guide, and its first download.",
    fields: [
      { name: "guide_id", says: ANY("guide") },
      { name: "did", says: "requested or downloaded" },
    ],
    example: { kind: "guide", guide_id: null, did: "downloaded" },
  },
  {
    kind: "page_view",
    label: "Views a page on your website",
    done: "Viewed",
    icon: "eye",
    group: "website",
    from: "Pages viewed on a tracked site by a browser that is remembered and joined to the person (by a sign-up or an email link). One per page per visit.",
    fields: [
      { name: "site_id", says: ANY("tracked site") },
      { name: "path", says: `a test on the page's path: ${TEXT_TEST}` },
    ],
    example: { kind: "page_view", site_id: null, path: { op: "starts_with", text: "/pricing" } },
    needs: "remembering_site",
  },
  {
    kind: "site_event",
    label: "Does something on your website",
    done: "Did",
    icon: "zap",
    group: "website",
    from: `A named event your website sends through ${HEAD.name}'s site script, for a remembered, joined browser.`,
    fields: [
      { name: "site_id", says: ANY("tracked site") },
      { name: "name", says: "the event's name: letters, digits, dots, dashes and underscores" },
      { name: "value", says: `a test on the event's value: ${TEXT_TEST}; or null for any` },
    ],
    example: { kind: "site_event", site_id: null, name: "demo_booked", value: null, source: "site" },
    needs: "site_events",
  },
  {
    kind: "survey_answer",
    label: "Answers a survey",
    done: "Answered",
    icon: "message-square-text",
    group: "surveys",
    from: "An answer to a survey in an email, or to the first scale question of a longer survey in Pampas, with its band.",
    fields: [
      { name: "survey_id", says: ANY("survey") },
      { name: "band", says: "low, middle or high, or null for any answer" },
    ],
    example: { kind: "survey_answer", survey_id: null, band: "low" },
  },
  {
    kind: "unsubscribed",
    label: "Unsubscribes from a topic",
    done: "Unsubscribed",
    icon: "bell-off",
    group: "surveys",
    from: "A person's own unsubscribe (never one a member or an import made).",
    fields: [{ name: "topic_id", says: ANY("topic") }],
    example: { kind: "unsubscribed", topic_id: null },
  },
  {
    kind: "outreach_reply",
    label: "Replies to outreach",
    done: "Replied",
    icon: "message-square-reply",
    group: "outreach",
    from: "A reply a person wrote to an outreach email (never an automatic one, a bounce or a request to stop). Never its words: only its label, once the Inbox sets one.",
    fields: [
      { name: "sequence_id", says: ANY("sequence") },
      { name: "label", says: "interested, not_now, wrong_person, left_alone or other; or null for any reply" },
    ],
    example: { kind: "outreach_reply", sequence_id: null, label: "interested" },
  },
  {
    kind: "outreach_click",
    label: "Clicks a link in outreach",
    done: "Clicked",
    icon: "mouse-pointer-click",
    group: "outreach",
    from: "The first click on each link of each outreach email, where the sequence counts clicks. Clicks a mail scanner makes are left out.",
    fields: [
      { name: "sequence_id", says: ANY("sequence") },
      { name: "link", says: `a test on the link's address (host and path): ${TEXT_TEST}; or null for any link` },
    ],
    example: { kind: "outreach_click", sequence_id: null, link: { op: "contains", text: "/case-studies" } },
  },
];

export const KIND_ICONS: Readonly<Record<ActivityKind, IconName>> = {
  ...(Object.fromEntries(ACTIVITY_KINDS.map((k) => [k.kind, k.icon])) as Record<MatchKind, IconName>),
  points: "plus",
};

export interface Named {
  id: string;
  name: string;
}
export interface ActivityLists {
  campaigns: Named[];
  forms: Array<Named & { fields: Array<{ key: string; label: string }> }>;
  guides: Named[];
  surveys: Named[];
  topics: Named[];
  sites: Named[];
  sequences: Named[];
  unavailable: Partial<Record<MatchKind, string>>;
}

/** Why a kind cannot work here yet, in words, or null. */
export const UNAVAILABLE_WORDS = {
  remembering_site: "No site remembers visitors yet (Settings, Websites).",
  site_events: "Your website sends no named events yet.",
} as const;
