import { HEAD } from "@/lib/brand/head";

export const ANALYTICS_FLAG_WORDS = {
  pages_views_only: {
    label: `${HEAD.name}'s pages: count views only`,
    on: "Views only: visitors are not told apart on your pages.",
    off: "Visitors, visits, bounce rate and visit length are counted on your pages.",
  },
  blog_views_only: {
    label: "The blog: count views only",
    on: "Views only: visitors are not told apart on the blog.",
    off: "Visitors, visits, bounce rate and visit length are counted on the blog.",
  },
  pages_no_countries: {
    label: `${HEAD.name}'s pages: do not look up countries`,
    on: "A visitor's address is never looked up on your pages.",
    off: "The country a visitor's address belongs to is counted on your pages, and the address dropped.",
  },
  blog_no_countries: {
    label: "The blog: do not look up countries",
    on: "A visitor's address is never looked up on the blog.",
    off: "The country a visitor's address belongs to is counted on the blog, and the address dropped.",
  },
} as const;

export const ANALYTICS_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can change how its pages and the blog count.`,
  flag: (label: string) => `Say on or off for ${label}.`,
  personOnly: "Only a person can release or send back a change a tool asked for.",
  sayWhy: "Say why it goes back.",
  noLongerWaiting: "Nothing waits here any more.",
  changed: "This changed after you opened it. Read it again.",
  manageFile: `Only a person who can manage ${HEAD.name} can fetch the country file.`,
  noteDay: "Give the note's day, such as 2026-11-12.",
  noteText: "A note is 1 to 140 characters.",
  noSite: (id: string) => `There is no tracked site ${id}. list_tracked_sites names each one.`,
  noNote: (id: string) => `There is no note ${id}.`,
  noteNotYours: `Only the person who wrote a note, or a person who can manage ${HEAD.name}, can remove it.`,
} as const;

export const RIGHT_NOW_WORDS = {
  title: "Right now",
  visitors: "Visitors now",
  visitorsHint: "A page in the last 5 minutes",
  views: "Page views in the last 30 minutes",
  line: "Counted on this server as pages arrive, and lost on a restart.",
  viewsOnly: "This site counts views only, so it shows page views alone.",
} as const;

export const COUNTING_PAGES = {
  title: `${HEAD.name}'s pages and the blog`,
  line: `How your pages and the blog count their visitors. Counting views only keeps nothing but the views; ${HEAD.name} tells visitors apart by default.`,
  asks: "Change how your pages and the blog count visitors",
  where: `${HEAD.name}'s pages and the blog`,
  confirm: "Your pages and the blog count this way at once.",
  releasedDone: "Released. Your pages and the blog count this way now.",
  sentBackDone: "Sent back. Your pages and the blog count as they did.",
  asked: (who: string) => `${who} asks to change how ${HEAD.name}'s pages and the blog count`,
  released: `Your change to how ${HEAD.name}'s pages and the blog count was released`,
  sentBack: `Your change to how ${HEAD.name}'s pages and the blog count was sent back`,
} as const;

export const GEO_TROUBLE = {
  noAnswer: "no answer",
  blocked: "the address was refused by the outbound guard",
  redirects: "too many redirects",
  notUp: "this month's file and last month's were not found",
  status: (n: number) => `the answer was ${n}`,
  tooLarge: "the file was larger than it can be",
  notGzip: "the file did not unpack",
  notMmdb: "the file is not a country file",
  wrongKind: "the file is of another kind",
  places: "the file placed known addresses in the wrong countries",
} as const;

export const COUNTRY_WORDS = {
  title: "Countries",
  regions: "Regions",
  unknown: "Unknown",
  missing: (checkedAt: string | null, trouble: string | null) =>
    `Countries appear once the country file has arrived. It is fetched each month from DB-IP${checkedAt ? `; last try ${checkedAt}${trouble ? `, failed: ${trouble}` : ""}` : ""}.`,
  stale: (month: string) => `The country file is from ${month}.`,
  tryAgain: "Try again",
  queued: "Fetching the country file: it is in within a minute or two.",
  off: "Countries are not looked up for this site.",
  handDrop: (dir: string) => `A server with no outbound network can have DB-IP's IP to Country Lite file put in ${dir} by hand.`,
  regionsMemory: "Regions read DB-IP's City Lite file as well, about 300 MB more memory on this server.",
} as const;

export const COLLECT_WORDS = {
  title: "What the script collects",
  line: "Each is on until you turn it off. Turning one on again is a raise an assistant's change waits on you for.",
  switches: {
    events: { label: "Named actions", short: "named actions", line: "A press on anything marked data-signup-event, and SiteSignup.event calls from your own code: the name you give, and up to five properties." },
    outbound: { label: "Outbound links", short: "outbound links", line: "A press on a link to another site: its host alone, never the full address." },
    download: { label: "File downloads", short: "file downloads", line: "A press on a link to a file with one of the endings below: its path, never its query." },
    form: { label: "Form submissions", short: "form submissions", line: "A form sent on your own pages: its id or name, never a field. Forms drawn by the script are sign-ups already." },
    not_found: { label: "Not-found pages", short: "not-found pages", line: 'A page carrying <meta name="signup-page" content="not-found">.' },
    engagement: { label: "Time on page and scroll depth", short: "time on page", line: "When a page is left: the seconds it was visible, how far down it was read, and the page before it on your site." },
  },
  endings: "File endings that count as downloads",
  willSend: "Will also send",
  endingsAdded: "File endings added",
  sendTitle: "Send actions from your site",
  sendLine: "Mark a button or link, or call SiteSignup.event from your own code.",
  attribute: '<a href="/book-a-check" data-signup-event="Book a check" data-signup-event-aisle="narrow">',
  stub: "window.SiteSignup=window.SiteSignup||{};SiteSignup.event=SiteSignup.event||function(){(SiteSignup.e=SiteSignup.e||[]).push(arguments)}",
  call: 'SiteSignup.event("Quote sent", { aisle: "narrow" }, { value: 1800, currency: "USD" })',
  rules:
    "A name is 1 to 60 characters, kept as you wrote it. At most five properties, each a short text, number or yes or no. A value is an amount and a three-letter currency. Never send names, email addresses, phone numbers or ids.",
  refuse: {
    shape: "Give collect as switches: events, auto, engagement and file_endings.",
    flag: (key: string) => `Say on or off for ${key}.`,
    auto: "auto lists outbound, download, form and not_found.",
    endings: `Give at most ${30} file endings, each letters and digits, such as pdf.`,
  },
} as const;

export function collectPrivacyWords(on: { events: boolean; outbound: boolean; download: boolean; form: boolean; notFound: boolean; engagement: boolean }): string[] {
  const out: string[] = [];
  if (on.events) out.push("We count the actions you take that our pages mark, such as pressing a button to book, by their names, with nothing you type.");
  const auto = [on.outbound ? "which other sites you follow a link to (their names only)" : "", on.download ? "which files you download" : "", on.form ? "which of our forms you send (never what you write in them)" : "", on.notFound ? "pages that are not found" : ""].filter(Boolean);
  if (auto.length) out.push(`We count ${auto.length > 1 ? `${auto.slice(0, -1).join(", ")} and ${auto.at(-1)}` : auto[0]}.`);
  if (on.engagement) out.push("When you leave a page we note how long it was on your screen and how far down you read, and the page you came from on our site.");
  return out;
}

/** Views only keeps the pages area's words exactly. */
export const PAGE_ESTIMATE_WORDS = [
  "Visitors are told apart within a day by a code made from the address and browser with a value that changes every day and is deleted; a visitor on three days counts three times. The address is not kept.",
  "Views count each time the page was opened. Visits that started here are visits whose first page was this one; a visit ends after 30 minutes without a page, and a one-page visit is a bounce. Visit length runs from a visit's first page to its last.",
  "Programs we recognise (search engines, link previews) are not counted. Ones that pass as a browser are, and one computer can add up to 60 views a minute.",
  "Sign-ups are people who filled in the form on this page. Confirmed: they also clicked the link in the email.",
  "Per 100 views: sign-ups for every 100 views in the same days.",
  "Days run midnight to midnight UTC.",
] as const;

/** Views only keeps the blog's words exactly. */
export const BLOG_ESTIMATE_WORDS = [
  "Visitors are told apart within a day by a code made from the address and browser with a value that changes every day and is deleted; a visitor on three days counts three times. The address is not kept.",
  "Views count each time the post was opened. Visits that started here are visits whose first page was this post; a visit ends after 30 minutes without a page, and a one-page visit is a bounce. Visit length runs from a visit's first page to its last.",
  "Programs we recognise (search engines, link previews) are not counted. Ones that pass as a browser are, and one computer can add up to 60 views a minute.",
  "Guide requests are people who asked for a guide on this post: one in it, or the blog's guide at the end of every post.",
  "Sign-ups are people who filled in a form on this post: one in it, or the blog's form at the end of every post. Confirmed: they also clicked the link in the email.",
  "Per 100 views: guide requests for every 100 views in the same days.",
  "Days run midnight to midnight UTC.",
] as const;

export const COUNTING_VISITORS = {
  line: "How visitors are told apart, and what is kept.",
  code:
    "Visitors are told apart within one day by a code made from their address and browser with a random value that changes every day. " +
    "The random value is kept on this server for its day only and deleted when the day ends; the code itself is never stored, so a visitor on three days counts three times. " +
    "Each visit is kept as a record of its pages and where it came from, with no address in it.",
} as const;

export const ESTIMATE_WORDS =
  "Visitors are told apart within a day by a code made from the address and browser with a value that changes every day and is deleted; a visitor on three days counts three times. " +
  "A visit ends after 30 minutes without a page, and a one-page visit is a bounce. The address is not kept. " +
  "Programs that say what they are are not counted, and browsers that block the script are not either. Days run midnight to midnight UTC.";

export const SOME_VIEWS_ONLY = "Sites set to count views only add their arrivals to visits and nothing to visitors.";

export function visitLength(seconds: number | null): string {
  if (seconds === null) return "None yet";
  const s = Math.round(seconds);
  const pair = (big: number, bigUnit: string, small: number, smallUnit: string) => (small ? `${big} ${bigUnit} ${small} ${smallUnit}` : `${big} ${bigUnit}`);
  if (s < 60) return `${s} s`;
  if (s < 3600) return pair(Math.floor(s / 60), "min", s % 60, "s");
  if (s < 86_400) return pair(Math.floor(s / 3600), "h", Math.floor((s % 3600) / 60), "min");
  const days = Math.floor(s / 86_400);
  return pair(days, days === 1 ? "day" : "days", Math.floor((s % 86_400) / 3600), "h");
}

export function countriesOut(rows: Array<{ country: string; views: number; visitors: number }> | null) {
  if (!rows) return {};
  return { countries: rows.map((r) => ({ country: r.country || null, views: r.views, visitors: r.visitors })), countries_credit: "IP Geolocation by DB-IP" };
}

export function visitorsOut(v: { visitors: number; visits: number; bounces: number; visitSeconds: number } | null) {
  if (!v) return {};
  return {
    visitors: v.visitors,
    visits_started_here: v.visits,
    bounce_rate_percent: v.visits ? Math.round((v.bounces / v.visits) * 1000) / 10 : null,
    visit_length_seconds: v.visits ? Math.round(v.visitSeconds / v.visits) : null,
  };
}

/** A share as a whole percentage, or "None yet". */
export const percent = (part: number, whole: number): string => (whole ? `${Math.round((part / whole) * 100)}%` : "None yet");

export function countryPrivacyWords(hosts: string | null, regions: boolean): string {
  return `${hosts ? `On ${hosts}, we` : "We"} look up the country${regions ? " (and region)" : ""} your address belongs to in a file kept on our own server, then drop the address.`;
}

export function estimatePrivacyWords(hosts: string | null): string {
  return (
    `${hosts ? `On ${hosts}, to` : "To"} count how many people visit, we make a code from your address and your browser's name with a random value that changes every day. ` +
    "The random value is kept on our server for that day only and deleted when the day ends (and from our backups as they expire), and the code itself is never stored, so we cannot recognise you on another day. " +
    "Each visit is kept as a record of its pages and where it came from, with no address in it, and with only a number that tells that day's visits of one visitor apart, which means nothing once the day's random value is deleted from the server and its backups."
  );
}
