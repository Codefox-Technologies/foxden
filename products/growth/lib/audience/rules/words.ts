import { HEAD } from "@/lib/brand/head";

export const FIELD_WORDS = {
  search: { label: "Name, address or company", group: "Contact" },
  email: { label: "Email address", group: "Contact" },
  first_name: { label: "First name", group: "Contact" },
  last_name: { label: "Last name", group: "Contact" },
  company: { label: "Company", group: "Contact" },
  tag: { label: "Tag", group: "Contact" },
  attribute: { label: "Attribute", group: "Contact" },
  source: { label: "How they arrived", group: "Contact" },
  added: { label: "Added", group: "Contact" },
  topic: { label: "Topic", group: "Mail" },
  do_not_mail: { label: "Do not mail", group: "Mail" },
  archived: { label: "Archived", group: "Mail" },
  managed_in_fennec: { label: "Managed in Fennec", group: "Contact" },
  form: { label: "Signed up through a form", group: "Mail" },
  campaign: { label: "Email", group: "Email" },
  clicked_any: { label: "Clicked any link", group: "Email" },
  survey: { label: "Survey answer", group: "Feedback" },
  pampas_answer: { label: "Answer in a longer survey", group: "Feedback" },
  site_action: { label: "Did an action on your site", group: "Website" },
  goal_reached: { label: "Reached a goal", group: "Website" },
  fennec_lifecycle: { label: "Lifecycle in Fennec", group: "Fennec" },
  fennec_deal_stage: { label: "Deal stage in Fennec", group: "Fennec" },
  fennec_lead_stage: { label: "Lead stage in Fennec", group: "Fennec" },
  activity: { label: "Did something", group: "Did something" },
  score: { label: "Score", group: "Score" },
  score_band: { label: "Score threshold", group: "Score" },
  top_interest: { label: "Top interest", group: "Score" },
  fennec_company: { label: "Their company in Fennec", group: "Company" },
  fennec_company_deals: { label: "Their company's deals in Fennec", group: "Company" },
} as const;

export const OP_WORDS = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  domain_is: "is at the domain",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  has: "has",
  has_not: "does not have",
  has_any: "has any of",
  has_all: "has all of",
  greater_than: "is more than",
  less_than: "is less than",
  at_least: "is at least",
  at_most: "is at most",
  is_set: "is set",
  is_not_set: "is not set",
  before: "before",
  after: "after",
  between: "between",
  in_last_days: "in the last",
  subscribed: "subscribed",
  not_subscribed: "not subscribed",
  unsubscribed: "unsubscribed",
  pending: "waiting to confirm",
  never: "never subscribed nor left",
  yes: "yes",
  no: "no",
  reason_is: "yes, because",
  was_sent: "was sent it",
  not_sent: "was not sent it",
  clicked: "clicked in it",
  not_clicked: "did not click in it",
  opened: "has a recorded open of it",
  no_open: "has no recorded open of it",
  left: "unsubscribed from it",
  capped: "was held back from it by the frequency cap",
  none_in_last_days: "none in the last",
  signed_up: "signed up and confirmed",
  not_signed_up: "did not sign up",
  high: "scored high (a promoter)",
  middle: "scored in the middle (a passive)",
  low: "scored low (a detractor)",
  answered: "answered",
  no_answer: "did not answer",
  asked_no_answer: "was asked, no answer",
  open_at: "has an open deal at",
  not_open_at: "has no open deal at",
  entered_in_last_days: "a deal moved to it in the last",
  did_in_last_days: "did it in the last",
  did_not_in_last_days: "did not do it in the last",
  did_ever: "ever did it",
  rose_by: "rose by",
  no_score: "has none",
  at_or_above: "is at or above",
  id_is: "is",
  vertical_is: "vertical is",
  size_is: "size is",
  location_contains: "location contains",
  score_at_least: "scores at least",
  people_at_least: "has at least",
  someone_did: "someone there did",
  is_customer: "is a customer",
  times_in_last_days: "at least this many times, in the last",
} as const;

export type OpKey = keyof typeof OP_WORDS;

export const LIFECYCLES = ["lead", "opportunity", "customer", "lost"] as const;
export type Lifecycle = (typeof LIFECYCLES)[number];
export const LIFECYCLE_WORDS: Readonly<Record<Lifecycle, string>> = { lead: "a lead", opportunity: "an opportunity", customer: "a customer", lost: "lost" };

export const MATCH_WORDS = {
  all: { label: "All of these", join: "and" },
  any: { label: "Any of these", join: "or" },
} as const;

export const KIND_WORDS = {
  dynamic: { label: "Live", sentence: "Its contacts change as your audience does: it is read again for every list and every send." },
  frozen: { label: "Frozen", sentence: "The contacts it held when it was frozen, and never anyone else." },
} as const;

export const EVERYONE = "Every contact who is not archived";

export const RULE_LIMITS = {
  /** The whole segment counted as the first. */
  depth: 3,
  conditions: 40,
  groups: 20,
  /** Characters. An attribute holds at most 500. */
  value: 500,
  values: 50,
  /** Characters, as a contact's attribute. */
  key: 60,
  days: 36_500,
} as const;

export const SEGMENT_LIMITS = { name: 80, description: 300, sample: 10 } as const;

export const SEGMENT_REFUSE = {
  notFound: "No segment has that id: list_segments, or the Segments page, names them.",
  archived: "This segment is archived and cannot be changed.",
  frozenRules: "A frozen segment's contacts never change: freeze a new one from the live segment it came from.",
  freezeFrozen: "This segment is frozen already: its contacts never change.",
  taken: "A segment with that name exists already.",
  restoreTaken: "A segment in use has that name: rename it first, then bring this one back.",
  noName: "Give the segment a name.",
  name: `Keep the name under ${SEGMENT_LIMITS.name} characters.`,
  description: `Keep the description under ${SEGMENT_LIMITS.description} characters.`,
  inUse: (campaign: string) => `"${campaign}" sends to this segment and is not done yet: archive the segment once no email in ${HEAD.name} sends to it.`,
  /** Its rules stay as they were when it was approved, until it is sent or cancelled. */
  rulesHeld: (campaign: string) =>
    `"${campaign}" goes to this segment and has been released or asked for: its rules stay as they were approved until that email is sent or cancelled. Make a new segment for other contacts.`,
  onSegment: "A segment cannot be built on another segment: clear the Segment filter, then save the rest as a segment.",
  unreadable: "This segment's rules no longer read: open it and save its rules again.",
} as const;
