import { HEAD } from "@/lib/brand/head";
import { waitingWords } from "@/lib/outward/words";
import { count } from "@/lib/audience/words";
import { moneyWords } from "@/lib/revenue/money";
import type { PlanGoalKind, PlanObjectKind } from "@/lib/db/schema";

/**
 * Every word the plans area says. A plan's results are what its things "brought or helped", never what they caused:
 * credit is a model, not a fact.
 */

export const PLAN_LIMITS = { name: 80, brief: 2_000, slug: 60 } as const;

export const GOAL_KINDS = ["signups", "deals", "revenue", "visits", "replies", "none"] as const satisfies readonly PlanGoalKind[];
export const PLAN_OBJECT_KINDS = ["campaign", "journey", "post", "page", "form", "blog_post", "short_link", "sequence"] as const satisfies readonly PlanObjectKind[];

export const KIND_WORDS: Readonly<Record<PlanObjectKind, { one: string; label: string }>> = {
  campaign: { one: "an email", label: "Email" },
  journey: { one: "a journey", label: "Journey" },
  post: { one: "a post", label: "Post" },
  page: { one: "a page", label: "Page" },
  form: { one: "a form", label: "Form" },
  blog_post: { one: "a blog post", label: "Blog post" },
  short_link: { one: "a short link", label: "Short link" },
  sequence: { one: "a sequence", label: "Sequence" },
};

export const STATE_WORDS: Readonly<Record<string, string>> = {
  draft: "Draft",
  waiting: waitingWords(false),
  scheduled: "Scheduled",
  sending: "Sending",
  paused: "Paused",
  sent: "Sent",
  cancelled: "Cancelled",
  live: "Live",
  archived: "Archived",
  publishing: "Publishing",
  published: "Published",
  partly_published: "Partly published",
  failed: "Failed",
  on: "On",
  off: "Off",
};

export const GOAL_WORDS: Readonly<Record<PlanGoalKind, { name: string; one: string; many: string }>> = {
  signups: { name: "Sign-ups", one: "sign-up", many: "sign-ups" },
  deals: { name: "Deals won", one: "deal won", many: "deals won" },
  revenue: { name: "Revenue credited", one: "", many: "" },
  visits: { name: "People who visited", one: "person visiting", many: "people visiting" },
  replies: { name: "Replies", one: "reply", many: "replies" },
  none: { name: "No goal", one: "", many: "" },
};

export const PLAN_REFUSE = {
  name: `A campaign needs a name of at most ${PLAN_LIMITS.name} characters.`,
  brief: `A brief is at most ${PLAN_LIMITS.brief} characters.`,
  slug: "A campaign's tag needs letters or numbers, such as spring-open-day, at most 60 characters.",
  slugTaken: (slug: string) => `Another live campaign already uses the tag ${slug}. Choose another tag, or archive that campaign first.`,
  goalKind: `A goal is one of ${GOAL_KINDS.join(", ")}.`,
  goalTarget: "A goal needs a target: a whole number above 0.",
  goalNone: "A campaign with no goal has no target.",
  revenueCurrency: "A revenue goal needs a currency: set the campaign's currency, such as USD.",
  day: (what: string) => `The ${what} day must be a date, such as 2027-03-12.`,
  days: "A campaign cannot end before it starts.",
  budget: "A budget is an amount of 0 or more, in hundredths of its currency.",
  currency: "A currency is its three-letter code, such as USD or EUR.",
  budgetCurrency: "A budget needs its currency.",
  owner: `The owner must be a person who can use ${HEAD.name}.`,
  notFound: (id: string) => `There is no campaign ${id}.`,
  archived: "This campaign is archived. Nothing in it can change.",
  notYours: `Only the campaign's owner, the person who made it or a person who can manage ${HEAD.name} can change it.`,
  stale: "Someone changed this campaign since you opened it. Your changes are still here: copy what you need, then reload.",
  version: "Send the campaign's version as you read it, so a change made since is not lost.",
  kind: `A thing in a campaign is one of ${PLAN_OBJECT_KINDS.map((k) => KIND_WORDS[k].one).join(", ")}.`,
  thingNotFound: (kind: PlanObjectKind, id: string) => `There is no ${KIND_WORDS[kind].label.toLowerCase()} ${id}.`,
  inOtherPlan: (kind: PlanObjectKind, plan: string) => `This ${KIND_WORDS[kind].label.toLowerCase()} is already in the campaign ${plan}. A thing is in one campaign at a time: take it out of that campaign first.`,
  notInPlan: (kind: PlanObjectKind) => `This ${KIND_WORDS[kind].label.toLowerCase()} is not in this campaign.`,
  journeyEmail: "This email is one of a journey's: add the journey to the campaign, and its emails count with it.",
  money: "Only people who can see revenue can set budgets, currencies, deals or revenue goals.",
} as const;

/** Never "caused". */
export const PLAN_RESULTS_WORDS = {
  broughtOrHelped: "brought or helped",
  honesty: "Brought or helped: a campaign counts what its things and its tag touched, each person once. Credit is a model, not a fact.",
  noMoney: "Money and cost are shown to people who can see revenue.",
  sequences: "Sequences leave no visit or click, so their replies and meetings come from Outreach, each person once.",
} as const;

export function dayWords(day: string, thisYear?: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  const withYear = thisYear !== undefined && d.getUTCFullYear() !== thisYear;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
}

export interface GoalLineInput {
  kind: PlanGoalKind;
  target: number | null;
  /** Null when it is not for this viewer (money they may not see). */
  current: number | null;
  currency?: string | null;
  endsOn: string | null;
  /** Days left until the end day, counting today; negative once it has ended; null with no end day. */
  daysLeft: number | null;
  thisYear?: number;
}

export function goalLine(g: GoalLineInput): string | null {
  if (g.kind === "none" || g.target === null) return null;
  const amount = (n: number) => (g.kind === "revenue" ? moneyWords({ minor: n, currency: g.currency ?? "" }) + " credited" : count(n, GOAL_WORDS[g.kind].one, GOAL_WORDS[g.kind].many));
  const so = (n: number) => (g.kind === "revenue" ? moneyWords({ minor: n, currency: g.currency ?? "" }) : n.toLocaleString("en-GB"));
  const by = g.endsOn ? ` by ${dayWords(g.endsOn, g.thisYear)}` : "";
  const head = `${amount(g.target)}${by}.`;
  if (g.current === null) return head;
  if (g.current >= g.target) return `${head} ${so(g.current)} so far: the goal is reached.`;
  if (g.daysLeft === null) return `${head} ${so(g.current)} so far.`;
  if (g.daysLeft < 1) return `${head} It ended with ${so(g.current)}.`;
  return `${head} ${so(g.current)} so far, ${g.daysLeft === 1 ? "1 day" : `${g.daysLeft} days`} left.`;
}

export function broughtLine(f: { signups: number; people: number; deals?: number }): string {
  const parts = [f.signups ? count(f.signups, "sign-up", "sign-ups") : null, f.deals ? count(f.deals, "deal", "deals") : null].filter(Boolean);
  if (!parts.length) return f.people ? `${count(f.people, "person", "people")} reached` : "Nothing brought or helped yet";
  return `${parts.join(" and ")} ${PLAN_RESULTS_WORDS.broughtOrHelped}`;
}

export function sequenceLine(f: { replies: number; meetings: number }): string {
  const parts = [f.replies ? count(f.replies, "reply", "replies") : null, f.meetings ? count(f.meetings, "meeting", "meetings") : null].filter(Boolean);
  return parts.length ? `${parts.join(" and ")} ${PLAN_RESULTS_WORDS.broughtOrHelped}` : "No replies yet";
}

export function daysWords(startsOn: string | null, endsOn: string | null, thisYear?: number): string {
  if (startsOn && endsOn) return `${dayWords(startsOn, thisYear)} to ${dayWords(endsOn, thisYear)}`;
  if (startsOn) return `From ${dayWords(startsOn, thisYear)}`;
  if (endsOn) return `Until ${dayWords(endsOn, thisYear)}`;
  return "No days set";
}

export const NEW_IN_PLAN: Readonly<Record<(typeof PLAN_OBJECT_KINDS)[number], string>> = {
  campaign: "/campaigns?new=1",
  post: "/posts/new",
  page: "/pages",
  form: "/forms",
  journey: "/journeys?new=1",
  blog_post: "/blog",
  short_link: "/links",
  sequence: "/outreach?new=1",
};

/** Carried by the address the new thing lands on (`?plan_note=`). */
export const PLAN_NOTES = ["archived", "not_yours", "not_found", "failed"] as const;
export type PlanNote = (typeof PLAN_NOTES)[number];

/** A plan note's words, or null for an address that carries none (or one that is not a note). */
export function planNoteWords(raw: string | null | undefined): { title: string; body: string } | null {
  if (!raw || !(PLAN_NOTES as readonly string[]).includes(raw)) return null;
  return { title: PLANS_COPY.outside.title, body: PLANS_COPY.outside[raw as PlanNote] };
}

export const PLANS_COPY = {
  list: {
    title: "Campaigns",
    description: "Each launch in one place: its goal, its days, what is in it and how it went.",
    live: "Live",
    archived: "Archived",
    emptyTitle: "No campaigns yet",
    emptyHint: "Make a campaign for a launch, then add the emails, posts and pages it uses.",
    noArchived: "No archived campaigns",
    noArchivedHint: "A campaign you archive is kept here with what was in it.",
    noGoal: "No goal yet",
    noThings: "Nothing in it yet",
    nobody: "Nobody yet",
    columns: { days: "Days", things: "Things", owner: "Owner" },
  },
  form: {
    newTitle: "New campaign",
    newDescription: "A campaign sends nothing: each thing in it goes out from its own page.",
    editTitle: (name: string) => `Edit ${name}`,
    name: "Name",
    nameHint: "Only your team sees it.",
    nameMissing: "A campaign needs a name.",
    goal: "Goal",
    goalHint: "Choose what the campaign should achieve.",
    target: "Target",
    targetHint: "A whole number. For revenue, whole units of the campaign's currency.",
    startsOn: "Starts",
    endsOn: "Ends",
    owner: "Owner",
    ownerHint: `A person who can use ${HEAD.place}.`,
    noOwner: "Nobody",
    choosePerson: "Choose a person",
    budget: "Budget",
    budgetHint: "Whole units, such as 5000.",
    currency: "Currency",
    currencyHint: "Three letters, such as USD.",
    brief: "Brief",
    briefHint: "What the launch is for, in a few lines.",
    make: "Make the campaign",
    making: "Making the campaign",
    save: "Save the changes",
    saving: "Saving",
  },
  record: {
    edit: "Edit",
    archive: "Archive",
    archiveConfirm: { title: "Archive this campaign?", message: "Its things stay as they are, and nothing is sent or stopped. It moves to the archived campaigns.", confirmLabel: "Archive" },
    archived: "Campaign archived",
    saved: "Saved",
    actionsFor: (name: string) => `Actions for ${name}`,
    archivedNote: "This campaign is archived. What was in it is kept here.",
    inIt: "What is in it",
    inItEmpty: "Nothing yet. Add an email, a post, a page or anything else the launch uses.",
    noDay: "No day",
    gone: "Gone since it was added",
    remove: "Remove",
    removeConfirm: (name: string) => ({ title: `Remove ${name} from the campaign?`, message: "It stays as it is: nothing is sent, stopped or changed. It stops counting for this campaign.", confirmLabel: "Remove" }),
    removed: "Removed from the campaign",
    add: "Add something that exists",
    addPlaceholder: "Search emails, posts, pages and more",
    addNone: "Nothing matches.",
    addButton: "Add to the campaign",
    added: "Added to the campaign.",
    already: "That is already in this campaign.",
    inPlan: (plan: string) => `In the campaign ${plan}`,
    newButton: "New",
    makeNew: "Make something new in this campaign",
    how: "How it went",
    figures: { people: "People reached", signups: "Sign-ups", visits: "People who visited", replies: "Replies", meetings: "Meetings booked", deals: "Deals brought or helped", credited: "Revenue credited", cost: "Cost", budget: "Budget" },
    byTag: (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "person" : "people"} came by the campaign's tag alone.`,
    tagLabel: "Campaign tag",
    noBudget: "None set",
  },
  outside: {
    title: "Made, but not added to the campaign",
    archived: "The campaign was archived. Add it to a live campaign from that campaign's page.",
    not_yours: PLAN_REFUSE.notYours,
    not_found: "That campaign no longer exists.",
    failed: "The campaign could not be reached. Add it from the campaign's page.",
  },
} as const;

/** A goal of money, said to a viewer who may not see revenue: what it is, never the amount. */
export const REVENUE_GOAL_HIDDEN = "A revenue goal, shown to people who can see revenue.";

export function planGoalWords(p: { goalKind: PlanGoalKind; goalTarget: number | null; currency: string | null; endsOn: string | null }, money: boolean, thisYear?: number): string | null {
  if (p.goalKind === "revenue" && !money && p.goalTarget !== null) return REVENUE_GOAL_HIDDEN;
  return goalLine({ kind: p.goalKind, target: p.goalTarget, current: null, currency: p.currency, endsOn: p.endsOn, daysLeft: null, thisYear });
}

/**
 * The goals a viewer may choose: without money, no deals or revenue goal unless the plan has one already. Empty when
 * the plan's goal is revenue and the viewer may not see money: the form then leaves the goal as it is.
 */
export function goalKindsFor(money: boolean, current: PlanGoalKind): PlanGoalKind[] {
  if (money) return ["none", ...GOAL_KINDS.filter((k) => k !== "none")];
  if (current === "revenue") return [];
  return ["none", ...GOAL_KINDS.filter((k) => k !== "none" && k !== "revenue" && (k !== "deals" || current === "deals"))];
}
