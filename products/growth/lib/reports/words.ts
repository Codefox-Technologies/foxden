import { HEAD } from "@/lib/brand/head";
import { REVENUE_REFUSE } from "@/lib/revenue/words";

const JOINED_WORDS: Record<string, string> = { added: "Added by hand", import: "Imported", form: "A form", fennec: "Fennec", guide: "A guide" };

/**
 * Every stored key a report's column holds, as a person reads it, by the column's id. A report's CSV and every
 * tool keep the stored key. The chart reads this file in the browser, so it imports no area's words: the journeys'
 * (`KIND_LABELS`, `ENROLMENT_COPY`, `EXIT_COPY`) and the networks' labels are repeated here and must match.
 */
export const COLUMN_VALUE_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  joined_by: JOINED_WORDS,
  kind: {
    signup: "Sign-up",
    view: "View",
    guide_request: "Guide asked for",
    answer: "Answer",
    referral: "Referral",
    click: "Ad click",
    run: "Sync",
    credit: "Credit for a win",
    cost: "Cost",
    opened: "Opened",
    clicked: "Clicked",
    unsubscribed: "Unsubscribed",
    marked_spam: "Marked as spam",
  },
  state: {
    subscribed: "Subscribed",
    pending: "Waiting to confirm",
    unsubscribed: "Unsubscribed",
    none: "Never subscribed",
    confirmed: "Confirmed",
    expired: "Expired",
    queued: "Queued",
    sending: "Sending",
    sent: "Sent",
    delivered: "Delivered",
    bounced: "Bounced",
    complained: "Marked as spam",
    skipped: "Skipped",
    failed: "Failed",
    publishing: "Publishing",
    published: "Published",
    unknown: "Not known",
  },
  do_not_mail: { unsubscribed: "Unsubscribed", bounced: "Bounced", complained: "Marked as spam", manual: "Added by hand", fennec: "From Fennec" },
  skip_reason: {
    unsubscribed: "Unsubscribed",
    not_subscribed: "Not on the topic",
    basis: "No basis to mail them",
    pending: "Not confirmed yet",
    suppressed: "On the do-not-mail list",
    archived: "Contact archived",
    topic_archived: "Topic archived",
    no_address: "No email address",
    erased: "Erased",
    cancelled: "Send cancelled",
    capped: "Over the mail cap",
  },
  variant: { a: "A", b: "B", c: "C" },
  opened: { post: "A post", category: "A category", index: "The blog's front page" },
  band: { low: "Low", middle: "Middle", high: "High" },
  referral_state: { pending: "Waiting", counted: "Counted", not_counted: "Not counted", held: "Held" },
  via: { hosted: "Its own page", embed: "Its page in a site's frame", site: "The company's own form", page: "A web page's form", pampas: "A Pampas form", post: "A blog post", script: "The site's script", popup: "A pop-up" },
  answer: { yes: "Yes", no: "No" },
  outcome: {
    done: "Done",
    partial: "Partly done",
    failed: "Failed",
    guarded: "Held by the guard",
    sent: "Sent",
    skipped: "Passed over",
    waited: "Waited",
    yes: "Yes",
    no: "No",
    ended: "Ended",
    lane_a: "Path A",
    lane_b: "Path B",
    unchanged: "Had it already",
    queued: "Queued",
  },
  model: { first: "First touch", last: "Last touch", linear: "Shared evenly" },
  cost_kind: { manual: "Entered by hand", paid: "From an ad account" },
  touch_kind: { visit: "A visit", email_click: "An email click", signup: "A sign-up", referral: "A referral", booking: "A meeting booked" },
  platform: { google: "Google", meta: "Meta", linkedin: "LinkedIn", microsoft: "Microsoft" },
  network: {
    bluesky: "Bluesky",
    mastodon: "Mastodon",
    linkedin: "LinkedIn",
    facebook: "Facebook",
    instagram: "Instagram",
    threads: "Threads",
    x: "X",
    tiktok: "TikTok",
    youtube: "YouTube",
    pinterest: "Pinterest",
    google_business: "Google Business Profile",
    reddit: "Reddit",
    telegram: "Telegram",
    discord: "Discord",
    slack: "Slack",
    other: "Another network",
  },
  step_kind: {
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
  },
  where_now: { held: "Waiting to enter", active: "In it now", done: "Finished", left: "Left" },
  exit_reason: {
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
  },
};

/** The export and the tools keep the stored value. */
export function valueWords(column: string | undefined, v: string): string {
  if (column === "source") return v === "direct" ? "Direct" : /^[a-z][a-z0-9_-]*$/.test(v) ? v.charAt(0).toUpperCase() + v.slice(1).replace(/[_-]+/g, " ") : v;
  return COLUMN_VALUE_WORDS[column ?? ""]?.[v] ?? v;
}

export function groupWords(column: { id?: string; label: string } | undefined, v: unknown): string {
  if (v === null || v === undefined || v === "") return column ? REPORT_WORDS.emptyGroup(column.label) : "Not set";
  return valueWords(column?.id, String(v));
}

export const REPORT_LIMITS = { name: 80, description: 140, columns: 12, filters: 10, values: 20, value: 300, groupBy: 2, measures: 4, groups: 200, read: 10_000, seconds: 15 } as const;
export const ROW_LIMITS = [50, 100, 200] as const;

export const REPORT_REFUSE = {
  dataset: (id: string, ids: readonly string[]) => `There is no dataset ${id}. It is one of ${ids.join(", ")}: list_datasets names each one.`,
  revenue: REVENUE_REFUSE.read,
  column: (id: string, dataset: string) => `The ${dataset} dataset has no column ${id}: list_datasets names its columns.`,
  noColumn: "Choose at least one column.",
  tooManyColumns: `A report shows at most ${REPORT_LIMITS.columns} columns.`,
  groupBy: (id: string) => `${id} cannot be a grouping: group by the day, the week, the month or a column list_datasets marks as one.`,
  tooManyGroups: "A report groups by at most two things, the second within the first.",
  sameGroup: "Group by two different things.",
  groupOrder: "Choose the first grouping before the second: the second groups within the first.",
  measureNoGroup: "Measures need a grouping: with no grouping a report lists rows, and Count is the only figure.",
  measure: (id: string) => `There is no measure ${id}: it is count, or sum, avg, min or max of a numeric column, as sum:opens.`,
  tooManyMeasures: `A report has Count and at most ${REPORT_LIMITS.measures - 1} more measures.`,
  columnNotGrouped: (label: string) => `${label} is neither a grouping nor a measure: with a grouping, every column is one or the other.`,
  filter: "A filter is a column, an operator (is, is_not, contains, not_contains, before, after, between, empty, not_empty) and its values.",
  filterOp: (op: string, label: string) => `${label} cannot be filtered with ${op}.`,
  filterValues: (label: string) => `Give ${label}'s filter the values it needs: between takes two, before and after one, empty none.`,
  tooManyFilters: `A report has at most ${REPORT_LIMITS.filters} filters, each with at most ${REPORT_LIMITS.values} values.`,
  sort: (id: string) => `Sort by one of the report's own columns or measures, not ${id}.`,
  limit: `Show 50, 100 or 200 rows.`,
  period: "A period is today, 7d, 30d, 90d, 12m, this_month, last_month, viewer (whoever opens it chooses), or from and to.",
  chart: (chart: string) => `This report cannot be drawn as ${chart}: bars need a grouping that is not a day, over time needs the day, week or month first, stack needs two groupings.`,
  name: `A report's name is 1 to ${REPORT_LIMITS.name} characters.`,
  description: `A description is at most ${REPORT_LIMITS.description} characters.`,
  notFound: (id: string) => `There is no report ${id} you can open. list_reports names them.`,
  notYours: `Only its maker, or a person who can manage ${HEAD.name} for everyone's report, changes a report.`,
  archived: "This report is archived: duplicate it to use it again.",
  stale: "This report changed after you read it. Read it again with get_report.",
  locked: "This report's filters are locked by its maker: open it as it is, or duplicate it to change them.",
  cursor: "That page marker is not one this report gave.",
  slow: `This report took longer than ${REPORT_LIMITS.seconds} seconds and was stopped: narrow its days or filters, or group it, and ask again.`,
  exportPeople: `This report names people: exporting it is for a person who can manage ${HEAD.name}, as exporting contacts is.`,
  /** A share or a mail goes to strangers: a report on one never names a person. */
  rideNames: "This report names people; group it before sharing it.",
  rideTooMany: "A link or a mail carries at most 10 reports.",
  rideManager: `Only a person who can manage ${HEAD.name} shares a report that reads revenue or ads.`,
} as const;

export const LINK_WORDS = {
  unknown: "This link does not open anything. Ask whoever sent you the mail for a new one.",
  ended: "This link has ended: it lives 14 days, and only while its mail still carries the report. The next mail brings a new one.",
  slow: "Too many opens from here in the last minute. Wait a minute and try again.",
} as const;

export const RIDE_WORDS = {
  names: "One report was left out: it now names people.",
  changed: "One report was left out: it changed after it was shared, and waits for a person to share it again.",
  told: (name: string) => `A report on the shared link ${name} now names people`,
  toldBody: "The link leaves it out. Group the report, or take it off the link.",
  toldMail: (name: string) => `A report in the Results mail ${name} now names people`,
  toldMailBody: "The mail leaves it out. Group the report, or take it off the mail.",
  csv: "CSV",
  csvLink: "Download the CSV, made when you open it",
} as const;

export const REPORT_WORDS = {
  other: (n: number) => `Other (${n} more)`,
  /** A cell that is not a group keeps the empty word. */
  emptyGroup: (column: string) =>
    /^(What|Where|When|How|Why|Who|Their|Yes)\b/.test(column) ? `${column}: not recorded` : `No ${/^[A-Z][a-z]/.test(column) ? column.charAt(0).toLowerCase() + column.slice(1) : column}`,
  total: "Total",
  money: "Money is in each currency's own amounts, never added across currencies.",
  empty: "Nothing in these tables for this period yet.",
  noFilters: "No filters",
  /** Its days and Results' can differ by hours at each end. */
  utcRevenue: "Its days are UTC days, while Results cuts Revenue's periods in the time zone set in Customers, so a month here and Results' month can differ by a few hours at each end.",
  capped: (n: number) => `Only the first ${n.toLocaleString("en-GB")} rows: narrow the period or the filters, or group the report, for the rest.`,
  before: (label: string) => `${label}, the period compared`,
  filterErased: "A filter named a person who was erased, so it was taken off this report. The rest of the report is as it was saved.",
} as const;

export const ERASED_CARD = "This card named a person who was erased.";

/** The tools' sentences name tools and raw operator ids for an assistant. */
const SCREEN_TAILS: ReadonlyArray<readonly [RegExp, string]> = [
  [/ It is one of [^.]*: list_datasets names each one\./, " Choose one of the datasets offered."],
  [/: list_datasets names its columns\./, "."],
  [/ or a column list_datasets marks as one\./, " or a column offered as a grouping."],
  [/ list_reports names them\./, ""],
  [/: get_report names them\./, "."],
  [/ Read it again with get_report\./, " Open it again."],
  [/^There is no measure .*: it is count, or sum, avg, min or max of a numeric column, as sum:opens\.$/, "There is no such measure: it is a count, or a sum, average, lowest or highest of a number."],
];
export function screenWords(refusal: string): string {
  if (refusal === REPORT_REFUSE.filter) return `A filter is a column, a test (${Object.values(FILTER_OP_WORDS).join(", ")}) and its values.`;
  const op = /^(.*) cannot be filtered with ([a-z_]+)\.$/.exec(refusal);
  if (op) return `${op[1]} cannot be filtered with "${FILTER_OP_WORDS[op[2]!] ?? op[2]}".`;
  return SCREEN_TAILS.reduce((s, [from, to]) => s.replace(from, to), refusal);
}

export const FILTER_OP_WORDS: Readonly<Record<string, string>> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  not_contains: "does not contain",
  before: "is before",
  after: "is after",
  between: "is between",
  empty: "is empty",
  not_empty: "is not empty",
};
