import type { AskRule, TrackingMode, UnknownRule } from "@/lib/db/schema/revenue";
import { HEAD } from "@/lib/brand/head";
import { daySpanWords, dayWords } from "@/lib/time/words";

/** Client-safe. */

export interface CardWords {
  countTitle: string;
  countBody: string;
  rememberTitle: string;
  rememberBody: string;
  yesCount: string;
  yesRemember: string;
  noLabel: string;
  /** The notice a told visitor reads on a site that remembers: remembered already, with a No. */
  noticeTitle: string;
  noticeBody: string;
  yesNotice: string;
}

export const DEFAULT_CARD_WORDS: CardWords = {
  countTitle: "Count your visit?",
  countBody: "We would like to count which pages you open and how you found us. We keep nothing that says who you are.",
  rememberTitle: "Remember you next time?",
  rememberBody:
    "If you say yes, this browser keeps a random number, so we can see your visits together and connect them to you if you sign up or open one of our emails.",
  yesCount: "Yes, count it",
  yesRemember: "Yes, remember me",
  noLabel: "No thanks",
  noticeTitle: "We remember this browser",
  noticeBody:
    "This browser keeps a random number, so we can see your visits together and connect them to you if you sign up or open one of our emails. Say no here, or in Privacy choices at any time.",
  yesNotice: "OK",
};

/**
 * Every remembered browser joined to a person lets forms and surveys know them. While `known_needs_yes` is on, this
 * sentence follows the remember question's line and the notice's, and only a yes to it counts.
 */
export const DEFAULT_KNOWN_LINE = "It also means our forms and surveys will not ask you again what you have told us.";
export const KNOWN_LINE_MAX = 240;
export const KNOWN_LINE_LABEL = "The forms and surveys sentence";
export const KNOWN_NEEDS_YES_LABEL = "Forms and surveys know a visitor only after a yes that says so";
export const KNOWN_NEEDS_YES_LINE =
  "Off: a remembered browser joined to a person lets your forms skip what they told you and keeps their survey answers with them. On: the remember question and the notice say so in one more sentence, and only a yes to it counts; a yes given before does not.";

/** The version Growth's own default words are kept as. */
export const DEFAULT_WORDS_VERSION = "default-3";

/** How long the visitor and answer cookies last: the visits' keeping period, or 25 months while visits are kept until deleted. */
export const cookieMonths = (keepMonths: number | null): number => keepMonths ?? 25;
export const cookieSeconds = (keepMonths: number | null): number => Math.round(cookieMonths(keepMonths) * 30.4375 * 86_400);

/** Advice, not a gate. */
export const PRIVACY_ADVICE = "Add your privacy notice on Settings, Websites: the remember question links to it.";

export const PRIVACY_TWO =
  "This is Site tracking's privacy notice, linked from the card. Each site on On your site keeps its own, linked under its forms and guides; while either is empty, the other is used.";

export const HOW_WE_USE = "How we use this";

export const CARD_WORD_LIMITS: Readonly<Record<keyof CardWords, number>> = {
  countTitle: 80,
  countBody: 400,
  rememberTitle: 80,
  rememberBody: 400,
  yesCount: 40,
  yesRemember: 40,
  noLabel: 40,
  noticeTitle: 80,
  noticeBody: 400,
  yesNotice: 40,
};

export const CARD_WORD_LABELS: Readonly<Record<keyof CardWords, string>> = {
  countTitle: "Count question",
  countBody: "Count question's line",
  rememberTitle: "Remember question",
  rememberBody: "Remember question's line",
  yesCount: "Yes to counting",
  yesRemember: "Yes to remembering",
  noLabel: "No",
  noticeTitle: "Notice",
  noticeBody: "Notice's line",
  yesNotice: "OK to the notice",
};

export const RULE_WORDS: Readonly<Record<AskRule, { label: string; line: string }>> = {
  ask: { label: "Ask first", line: "Nothing is sent and nothing is stored until the visitor says yes." },
  tell: {
    label: "Tell, and let them say no",
    line: "Counting runs at once, and on a site that remembers so does remembering, with a notice; Privacy choices lets them say no, free, at any time.",
  },
};

export const MODE_WORDS: Readonly<Record<TrackingMode, { label: string; line: string }>> = {
  off: { label: "Off", line: "Nothing runs on the site; nothing new is kept." },
  count: { label: "Count", line: "Pages opened and where visits came from. Nothing stored on the visitor's device, nothing about any visitor." },
  remember: {
    label: "Count and remember",
    line: "As Count, and a random number in a cookie, so their visits join their record once they are known: from the first page where visitors are told, after a yes where they are asked.",
  },
};

/** A time zone that places nobody (none, UTC, GMT, an Etc/ zone): the company's choice, as everywhere else by default. */
export const UNKNOWN_RULE_WORDS: Readonly<Record<UnknownRule, { label: string; line: string }>> = {
  elsewhere: { label: "As everywhere else", line: "A visitor whose time zone places nobody follows the rule for everywhere else." },
  ask: { label: "Ask first", line: "A visitor whose time zone places nobody is asked first, whatever the other rules say." },
};

export const SITE_FLAG_WORDS = {
  clicks_after_yes: {
    label: "Ad click ids on visits only after a yes",
    on: "Which ad a visit came from is read only for a visitor who said yes. A sign-up's click ids follow Settings, Privacy, not this switch.",
    off: "Which ad a visit came from is read on every counted page, so visits from ads count as paid. A sign-up's click ids follow Settings, Privacy, not this switch.",
  },
  remember_after_yes: {
    label: "Remember only after a yes",
    on: "On a site that remembers, every visitor is asked before the browser is remembered.",
    off: "On a site that remembers, a told visitor is remembered from the first page and the card is a notice with a No.",
  },
  needs_privacy_notice: {
    label: "Refuse to remember without a privacy notice",
    on: "This site remembers visitors only while your privacy notice's address is set.",
    off: "This site may remember visitors before your privacy notice's address is set; the card then has no link to it.",
  },
  views_only: {
    label: "Count views only",
    on: "Page views and arrivals only: visitors are not told apart, and a visit is an arrival from elsewhere.",
    off: "Visitors, visits, bounce rate and visit length are counted.",
  },
  no_countries: {
    label: "Do not look up countries",
    on: "A visitor's address is never looked up: no countries are counted for this site.",
    off: "The country a visitor's address belongs to is looked up in a file on this server, and the address dropped.",
  },
  regions: {
    label: "Read regions too",
    on: "The region (a state or province) is read as well, from DB-IP's City Lite file: about 300 MB more memory on this server.",
    off: "Countries only.",
  },
  devices_after_yes: {
    label: "Count devices only for visitors who said yes",
    on: "Devices are counted only for visitors who said yes: a remembered browser, or a visitor where you ask first.",
    off: "Device, browser and system are counted on every counted page, as three words; the browser's name is not kept.",
  },
} as const;

/** What holds in every region and is not a setting. */
export const FIXED_RULES =
  "A No on the card or in Privacy choices is always a no: the browser is forgotten, and Privacy choices' No stops the counting too.";

export const GPC_WORDS = {
  label: "Treat Global Privacy Control as a no",
  description: "A browser that sends it is never remembered, no ad click id is read from it, its sign-ups join no visits, and a sign-up from it is a no to ads unless the person ticks yes.",
} as const;

/**
 * Never claim "compliant" or "no banner needed": the company running Growth answers for its own use of it.
 * `get_privacy_words` keeps the field name `counsel` for this.
 */
export const COUNSEL_LINE = `The company running ${HEAD.name} answers for its own use of it under its own laws.`;

export const ONE_LINE =
  "Tracking runs in your site's one line, the one from On your site, where a website is added and its visits start being counted; there is nothing else to paste.";

/** The line counts only on an address a live site on On your site lists, so a tracked host none lists is said plainly. */
export const ON_YOUR_SITE_WORDS = {
  missing: (host: string) => `No site on On your site has the address ${host}: add it there (it need not show anything).`,
  listedBy: (host: string, names: readonly string[]) => `${host}: ${names.join(", ")}, on On your site.`,
  /** While tracking is on where a site there lists the address: an older copy of its sentence is now wrong. */
  recopy:
    "If you copied On your site's sentence for your privacy notice before tracking started here, copy it again from that site's page: it now says the same line counts visits and sets cookies.",
  quiet: (missing: readonly string[]) => (missing.length ? ON_YOUR_SITE_WORDS.missing(missing.join(", ")) : "Is the line from On your site still on every page?"),
} as const;

export const CHOICES_SNIPPET = '<a href="#" data-signup-choices>Privacy choices</a>';
export const CONSENT_CALL = "window.SiteSignup.consent(true)";
export const EXTERNAL_ATTRIBUTE = 'data-consent="external"';

export const SITE_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can add or change a site that is tracked.`,
  personOnly: "Only a person decides on what a tool asked for, on the site's page.",
  notFound: (id: string) => `There is no tracked site ${id}. list_tracked_sites names each one.`,
  archived: "That site is archived: its counts are kept, and it cannot be changed or turned on.",
  /** A tool may turn the switch on at once, never off while the hold is on. */
  noticeOffByTool: 'While the hold is on, a tool cannot turn off "Refuse to remember without a privacy notice": a person turns it off on Settings, Websites.',
  /** A cookie domain covering more hosts is a person's while the hold is on. */
  cookieWiderByTool: "While the hold is on, a tool cannot widen a site's cookie domain to cover more addresses: a person changes it on Settings, Websites.",
  name: "Give the site a name of 1 to 80 characters.",
  hosts: "Give the site 1 to 10 addresses, each a host name alone, such as www.yourcompany.com.",
  host: (given: string) => `${given} is not a host name alone. Give it as www.yourcompany.com, with no path.`,
  number: "Give a host name, not an address made of numbers.",
  suffix: (host: string) => `${host} is a public suffix, not a website of your own.`,
  ours: (host: string, app: string) => `${host} is where ${app} runs, not your website.`,
  taken: (host: string) => `${host} is already on another tracked site. One address is on one site.`,
  cookieDomain: (domain: string) => `The cookie domain ${domain} must be an address every one of the site's addresses ends in.`,
  mode: "Say off, count or remember.",
  flag: (what: string) => `Say true or false for ${what}.`,
  privacy: "This site refuses to remember visitors without your privacy notice: set its address on Settings, Websites, or turn the site's switch off.",
  lastHost: "A site keeps at least one address: add the new one first, then remove the old.",
  noLongerWaiting: "That ask no longer waits: it was decided, or the site changed since.",
  changed: "The site's ask changed since you opened it. Look again, then release it.",
  sayWhy: "Say why it goes back, so whoever asked can put it right.",
  nothingAsked: "Nothing waits on that site.",
} as const;

export const RULES_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can change the rules for asking.`,
  personOnly: "Only a person decides on what a tool asked for, on Settings, Websites.",
  rule: (region: string) => `Say ask or tell for ${region}.`,
  unknownRule: "Say ask or elsewhere for a time zone that places nobody.",
  gpcByTool: "A tool cannot stop treating Global Privacy Control as a no: it widens who is remembered and sent to ads. A person does it on Settings, Websites.",
  word: (label: string, max: number) => `${label}: give 1 to ${max} characters, or nothing for ${HEAD.name}'s default words.`,
  privacy: "The privacy notice's address must be an https address of 2,000 characters at most.",
  privacyInUse: "A site that refuses to remember without your privacy notice remembers visitors: the notice cannot be removed while it does.",
  keep: "Keep visits for 1 to 25 months, or until deleted (null).",
  flag: (what: string) => `Say true or false for ${what}.`,
  noLongerWaiting: "That ask no longer waits: it was decided, or the rules changed since.",
  changed: "The rules' ask changed since you opened it. Look again, then release it.",
  sayWhy: "Say why it goes back, so whoever asked can put it right.",
} as const;

export const SITE_ASK_COPY = {
  asksSite: "Turn on tracking",
  asksRules: "Change the rules for asking",
  rulesTitle: "The rules for asking",
} as const;

export const WEBSITE_COPY = {
  line: "How many people visit your website, from where, and which pages they read.",
  emptyManager: "Add your website to see where visits come from.",
  emptyMember: "A person who can manage it adds your website on On your site.",
  noCampaigns: "No visit came with campaign tags in this period. Tag a link and its visits show here.",
  answers: (yes: number, no: number) => {
    const all = yes + no;
    return all ? `${yes.toLocaleString("en-GB")} said yes and ${no.toLocaleString("en-GB")} said no (${Math.round((yes / all) * 100)}% yes).` : "Nobody has answered yet.";
  },
  words:
    "Visits are arrivals: a page opened from another site, a link, or an address typed in. Page views count every page. " +
    `${HEAD.name} does not tell visitors apart unless they are remembered. Visitors in a region you set to be asked first are counted only after a yes. ` +
    "Programs that say what they are are not counted, and browsers that block the script are not either. Days run midnight to midnight UTC.",
  remembered: (visitors: number, known: number) =>
    `${visitors.toLocaleString("en-GB")} remembered ${visitors === 1 ? "browser" : "browsers"} visited; ${known.toLocaleString("en-GB")} of them ${known === 1 ? "is a known person" : "are known people"}.`,
  growthPagesWords: `${HEAD.name}'s own pages and blog count every view on the server, with nothing stored on the visitor's device; a view is a visit here. Days run midnight to midnight UTC.`,
} as const;

export const TAG_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can change the list of campaign names.`,
  slug: "Give the campaign name as words or a tag, such as spring-open-day.",
  taken: (slug: string) => `${slug} is already a campaign name.`,
  notFound: (id: string) => `There is no campaign name ${id}. list_campaign_names names each one.`,
} as const;

export const PEOPLE_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can record that someone asked for their visits not to be connected.`,
  notFound: (id: string) => `There is no contact ${id}. list_contacts names each one.`,
} as const;

export const VISITS_COPY = {
  title: "Your visits to our website",
  connected: "If our website remembers your browser, we connect your visits there to you, so we can see what brought you to us.",
  stop: "Stop connecting my visits to me",
  stopped: "Your visits are not connected to you. Your earlier visits and what they showed are deleted.",
  connect: "Connect my visits again",
  notConnected: "Their visits are not connected",
} as const;

export const DEALS_COPY = {
  manage: `Only a person who can manage ${HEAD.name} can ask for Fennec's deals to be read now.`,
  notLinked: "Fennec is not linked, so there are no deals to read.",
  noDoor: "Fennec does not offer deals yet: update Fennec.",
  troubleTitle: "Fennec's deals have not been read for an hour",
  trouble: {
    off: "Fennec is not linked.",
    unreachable: "Fennec did not answer. Nothing is lost: the deals are read from where they left off once it answers.",
    refused: "Fennec refused the request: check that both ends hold the same link secret.",
    busy: "Fennec asked us to slow down; the deals are read again shortly.",
    unreadable: `Fennec answered something ${HEAD.name} cannot read. Update both apps to the same release.`,
  },
  read: (deals: number, won: number) => `${deals.toLocaleString("en-GB")} ${deals === 1 ? "deal" : "deals"}, ${won.toLocaleString("en-GB")} won.`,
} as const;

export const CHANNELS_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can change the channels.`,
  stale: "The channels changed since you read them. Read them again (list_channels) and make your change on what is there now.",
  shape: "Send channels and rules as lists.",
  tooMany: "At most 30 channels.",
  tooManyRules: "At most 100 rules.",
  name: "Each channel needs a name of at most 40 characters.",
  twice: (name: string) => `There are two channels called ${name}. Give each its own name.`,
  unknown: (id: string) => `There is no channel ${id}. A new channel is sent with its name alone.`,
  fixed: (name: string) => `${name} cannot be removed: every touch must have a channel.`,
  ruleChannel: (n: number) => `Rule ${n} names a channel that is not in the list.`,
  conditions: (n: number) => `Rule ${n} needs one to five conditions.`,
  condition: (n: number) => `Rule ${n} has a condition that is not one of: source, medium, campaign, referrer or click, with is, contains, starts, ends or any.`,
  values: (n: number) => `Rule ${n} has a condition with no value, or one over 100 characters (at most 50 values; "any" takes none).`,
} as const;

/** Under every revenue figure, on screen and in every tool's answer. */
export const REVENUE_HONESTY = `Credit is a model, not a fact. It shares what you won between the touches ${HEAD.name} saw; it cannot say what would have happened without them.`;

export const MODEL_NAMES = { first: "First touch", last: "Last touch", linear: "Linear" } as const;
export const MODEL_WORDS = {
  first: "First touch: each deal goes to how its people first found you.",
  last: "Last touch: each deal goes to the last thing they did before it was won.",
  linear: "Linear: each deal is shared equally between every touch on the way.",
} as const;

export const REVENUE_REFUSE = {
  read: `Revenue is shown to people who can manage ${HEAD.name}. A manager can open it to everyone on Settings, Websites.`,
  manageRules: `Only a person who can manage ${HEAD.name} can change how results are worked out.`,
  lookback: "The lookback is a whole number of days from 30 to 730.",
  model: "The model is first, last or linear.",
  seenBy: "Revenue is seen by managers or everyone.",
} as const;

export const REVENUE_COPY = {
  line: "From the first visit to the won deal. Every figure opens the deals behind it.",
  saw: "Touches are what was seen: remembered visits of people who said yes, clicks in your emails, sign-ups.",
  months: (tz: string) => `Periods follow the time zone set in Customers (${tz}); visits are counted by UTC day.`,
  notLinked: "Link Fennec and each won deal appears here with the touches that led to it.",
  noWon: (period: string) => `No deal was won ${period.toLowerCase()}. Pick another period.`,
  noTouch: "Only visits from browsers your site remembers, clicks in your emails and sign-ups are seen.",
  kinds: { brought: "Brought", helped: "Helped", none: "No touch recorded" },
  /**
   * The path's visits come from the daily totals, by UTC day, while its sign-ups and deals follow the period in
   * Fennec's time zone, so the label says so.
   */
  pathVisits: "visits, by UTC day",
} as const;

export const COSTS_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can enter or change a cost.`,
  fromAds: "From ads: change it there.",
  notFound: (id: string) => `There is no cost ${id}. list_costs names each one.`,
  day: "Give the first and last day as YYYY-MM-DD.",
  span: "The last day comes on or after the first, at most a year later.",
  amount: "The amount is a whole number of hundredths of the currency (as Fennec keeps every currency: 1000 JPY is 100000), above zero.",
  currency: "The currency is three letters, such as USD or EUR.",
  channel: "Name one of the channels (list_channels).",
  campaign: "A campaign name is at most 100 characters.",
  thing: "A thing is a kind (campaign, journey, page, form, post or short_link) with its id, or neither.",
  note: "A note is at most 300 characters.",
  countWithAds: "count_with_ads is true or false.",
} as const;
/** Days as a person reads them: "3 to 9 Dec 2026", "30 Nov to 2 Dec 2026", "9 Dec 2026", joined by commas. */
const daysWords = (spans: ReadonlyArray<{ from: string; to: string }>) =>
  spans.map((x) => (x.from !== x.to && x.from.slice(0, 7) === x.to.slice(0, 7) ? `${Number(x.from.slice(8, 10))} to ${dayWords(x.to)}` : daySpanWords(x.from, x.to))).join(", ");
export const COSTS_COPY = {
  line: "What was spent, so Results can say what a customer cost.",
  empty: "Add what you spend (ads, boosted posts, an event, a designer) and Results says what each new customer cost.",
  noSpend: "No spend entered",
  fromAds: "Read from your ad account. Change it there.",
  /** A cost on a thing removed since: what it was, never its stored id. */
  goneThing: (kind: string) => `A ${kind.replace(/_/g, " ")} since removed`,
  spentFrom: (ads: boolean, recorded: boolean) => (ads && recorded ? "From your ad platforms and recorded costs" : ads ? "Read from your ad platforms" : "From recorded costs"),
  notCounted: (spans: ReadonlyArray<{ from: string; to: string }>) => `Not counted for ${daysWords(spans)}: ad spend read from the platform covers those days.`,
  countedAsWell: (spans: ReadonlyArray<{ from: string; to: string }>) => `Counted as well as the ad spend read from the platform for ${daysWords(spans)}.`,
  countAsWell: "Count this as well as ad spend",
  stopCountingAsWell: "Stop counting it on top",
  fromAdsLine: (days: number) => `${days} ${days === 1 ? "day" : "days"} read from your ad platforms, campaign by campaign on Ads, Spend.`,
} as const;

export const TOLD_COPY = {
  title: "How they heard about us",
  saw: "What we saw",
  told: "What they told us",
  sawCount: (people: number) => (people === 1 ? "1 person signed up, by the channel of their first touch" : `${people.toLocaleString("en-GB")} people signed up, by the channel of their first touch`),
  toldCount: (people: number) => (people === 1 ? "1 person answered How did you hear about us?" : `${people.toLocaleString("en-GB")} people answered How did you hear about us?`),
  sawNone: "No one signed up in this period.",
  toldNone: "No one answered in this period. Ask with the How did you hear about us? survey, or add the question to a form.",
  moreWords: (more: number) => `, and ${more} more`,
  apart: "Tracking cannot see a podcast or a colleague's word, so the two are shown apart and neither counts toward credit. Each person's newest answer counts once.",
  theirWords: "In their own words",
  noTouch: "No touch recorded yet",
} as const;
