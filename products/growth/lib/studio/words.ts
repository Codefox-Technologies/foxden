import { HEAD } from "@/lib/brand/head";

/** Client-safe: no server import. */

export const VOICE_LIMITS = { tone: 1000, words: 40, word: 40, signOff: 120, examples: 5, exampleLabel: 80, exampleText: 2000, hashtags: 20, hashtag: 40 } as const;

export const HASHTAG_SHAPE = /^#[\p{L}\p{N}_]{1,40}$/u;

export const VOICE_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} changes the brand voice.`,
  tone: `Keep the tone under ${VOICE_LIMITS.tone.toLocaleString("en-GB")} characters.`,
  words: `Up to ${VOICE_LIMITS.words} words in each list, each up to ${VOICE_LIMITS.word} characters.`,
  signOff: `Keep the sign-off under ${VOICE_LIMITS.signOff} characters.`,
  examples: `Up to five examples, each up to ${VOICE_LIMITS.exampleText.toLocaleString("en-GB")} characters, with a label of up to ${VOICE_LIMITS.exampleLabel}.`,
  both: (word: string) => `A word cannot be one you use and one you avoid: ${word}.`,
  hashtags: `Up to ${VOICE_LIMITS.hashtags} hashtags, each a # and up to ${VOICE_LIMITS.hashtag} letters, digits or underscores.`,
  undo: "There is no earlier version to go back to.",
} as const;

export const MATERIAL_OFF = "The studio on this server reads no other product: it writes from a brief, a past email and the brand voice.";

export const WORDS_REFUSE = {
  unnamed: "A customer",
  tooMany: "Quote at most three customers in one draft.",
  quoteGone: "No testimonial has that id: list_testimonials names them.",
  quoteWaiting: (who: string) => `${who}'s words are waiting for their agreement: quote them once they agree.`,
  quoteWithdrawn: (who: string) => `${who} withdrew their agreement: their words cannot be quoted.`,
  quoteArchived: (who: string) => `${who}'s contact is archived: their words are not quoted until the contact is brought back.`,
} as const;

export const WORDS_COPY = {
  quoteLabel: "Quote a customer",
  quoteHint: "Their words as they agreed to them, set apart with their name. Only words a customer agreed to are offered.",
} as const;

export const SETTINGS_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} changes what the studio may read.`,
  shape: "Say true or false for each source.",
  materialOff: MATERIAL_OFF,
  pictures: `Only a person who can manage ${HEAD.name} changes how pictures are described.`,
  picturesShape: "Say true or false for say_ai_pictures.",
  quotes: `Only a person who can manage ${HEAD.name} changes what a customer quote needs.`,
  quotesShape: "Say true or false for quotes_need_release.",
} as const;

export const QUOTES_COPY = {
  title: "Customer quotes",
  line: "By default a person in your team ticks We may quote them on a customer's words, and who ticked it and when are kept. Turn this on to quote a customer only with their own agreement: their click on their link, or a release they sign in Corsac.",
  label: "Customer quotes need a signed release",
} as const;

export const AI_PICTURES_COPY = {
  title: "Saying a picture is made with AI",
  label: "A picture made with AI says so at the end of its description",
  line: "Pictures made here always carry the industry's 'made by AI' mark in the file. Some networks and servers ask you to say so in the post too: mastodon.social does.",
  readOnly: `Only a person who can manage ${HEAD.name} changes this.`,
} as const;

export const KIND_LABEL = { email: "Email", post: "Post", page: "Page", blog_post: "Blog post" } as const;
export const KIND_WORD = { email: "an email", post: "a post", page: "a page" } as const;

/** An archive or an erase never names who it was. */
export const FORGET_WORDS = {
  withdrew: (name: string) => `${name} withdrew their agreement, so their words were taken out.`,
  gone: "A customer quoted here is no longer a contact, so their words were taken out.",
} as const;

export const SOURCE_WORDS = {
  calls: { label: "Calls from Cape", app: "Cape", kind: "call" },
  meetings: { label: "Meetings from Arctic", app: "Arctic", kind: "meeting" },
  pages: { label: "Pages from Documents", app: "Library", kind: "page" },
} as const;

export const STUDIO_COPY = {
  title: "Studio",
  description: "Write emails, posts, pages and blog posts from what your customers and your team said, in your company's voice.",
  descriptionAlone: "Write an email, a post, a page or a blog post from a brief or something you made before, in your company's voice.",
  materialOffEmpty: "Set your brand voice, and the studio drafts an email from a brief once AI is on.",
  voiceLine: "Drafts follow it, and Check points out a word you avoid.",
  readLine: "Each person reads only what they can open in that app.",
  aloneEmpty: `Material from calls, meetings and pages appears here when ${HEAD.name} is connected to Foxden Admin.`,
  connectedEmpty: "Calls, meetings and pages in Documents you can open appear here.",
  setVoice: "Set your brand voice",
  noVoice: "No brand voice yet.",
} as const;

export const VOICE_FROM_SITE = {
  question: "Where is your website?",
  hint: `${HEAD.name} reads up to five of its public pages, the ones its robots.txt allows, and proposes a tone, words and two example lines. Nothing is saved until you press Save.`,
  button: "Read my website",
  working: "Reading your website…",
  read: (pages: number, host: string) => `Read ${pages} ${pages === 1 ? "page" : "pages"} of ${host}. Use what fits, keep what you wrote, then Save.`,
  allIn: "Every proposal is in the form. Save to keep them.",
  cardLink: "Take it from your website",
  startDetail: `How your drafts sound. Type your website's address and ${HEAD.name} proposes it, or write it yourself.`,
  startDetailAlone: "How your drafts sound: a tone, words you use and avoid, and example lines. Write it once and every draft follows it.",
  manage: `Only a person who can manage ${HEAD.name} sets the brand voice, so only they read a website for it.`,
  address: "Type your website's address, such as larkmoor.co.uk or https://larkmoor.co.uk.",
  https: "Only an https website can be read.",
  private: "That address cannot be read from here: it is not a public website.",
  notFound: (host: string) => `No site answers at ${host}: its name was not found. Check the address, or write the voice yourself.`,
  robots: (host: string) => `${host}'s robots.txt does not allow ${HEAD.name} to read its pages, so nothing was read. Write the voice yourself below.`,
  robotsUnread: (host: string) => `${host}'s robots.txt could not be read just now, so its pages were not read. Try again in a few minutes, or write the voice yourself.`,
  unread: (host: string, why: string) => `${host} could not be read just now: ${why} Try again, or write the voice yourself.`,
  empty: (host: string) => `${host}'s pages hold too few words to hear a voice in. Write it yourself below.`,
  malformed: `The proposal did not come back in a shape ${HEAD.name} can read, so none of it was used. Try again, or write the voice yourself.`,
  nothing: "The proposal came back with nothing usable in it. Try again, or write the voice yourself.",
  failed: "The website was read, but the proposal could not be made just now. Try again in a minute.",
  usedTone: "The tone is in. Save to keep it.",
  usedWords: "The words are in. Save to keep them.",
  usedExample: "The example is in. Save to keep it.",
  examplesFull: "The examples are full. Remove one first to use this line.",
  noText: "its page holds no text to read.",
  status: (status: number) => (status === 403 || status === 401 ? `it refused to be read (${status}).` : status === 404 || status === 410 ? `the page is not there (${status}).` : status === 429 ? "it asked for fewer reads for now (429)." : `it answered with an error (${status}).`),
} as const;

export const avoidedAdvice = (word: string, where: string) => `Your brand voice avoids "${word}": it is in ${where}.`;

export const DRAFT_LIMITS = { brief: 4000, name: 80, material: 5, perHour: 30, keptDiscardedDays: 90 } as const;

export const DRAFT_REFUSE = {
  empty: "Write what the email should say, or pick a customer's words to start from.",
  brief: `Keep what it should say under ${DRAFT_LIMITS.brief.toLocaleString("en-GB")} characters.`,
  name: `Give the draft a name of up to ${DRAFT_LIMITS.name} characters.`,
  material: "Pick at most five pieces of material.",
  notReadable: "This kind of material is not readable yet.",
  notMaterial: "That is not material the studio can read: list_studio_material names it.",
  rate: "That is a lot of drafts in an hour. Try again in a few minutes.",
  notFound: "No draft of yours has that id: list_studio_drafts names them.",
  used: "This draft became an email or a template already: open it there.",
  discarded: "This draft was discarded. Restore it first.",
  notDiscarded: "Only a discarded draft can be restored.",
  subject: (n: number) => `Choose one of the draft's subject lines: 1 to ${n}.`,
  as: "Say campaign, template, post, series_post, page or journey_email.",
  startCampaign: "No email has that id to start from: list_campaigns names them.",
  startTemplate: "No template has that id to start from: list_templates names them.",
  startBoth: "Start from an email or from a template, not both.",
  requestId: "A request_id is 8 to 64 letters, digits, - or _. Send the same one again to get what the first call made.",
  noAgain: "Draft again works on a draft the studio drafted, not one made from customer words alone.",
  kind: (kind: "email" | "post" | "page" | "blog_post") =>
    kind === "email" ? "This draft is for an email. Use it as an email or a template." : kind === "blog_post" ? "This draft is for a blog post. Use it as a blog post." : `This draft is for a ${kind}. Use it as a ${kind}.`,
  notEmail: "That draft is not an email: suggest subject lines for an email draft.",
} as const;

export const DRAFT_STATE_COPY = {
  ready: { label: "Ready", tone: "success" },
  used: { label: "Used", tone: "neutral" },
  discarded: { label: "Discarded", tone: "quiet" },
} as const;

const KIND_WORDS = { call: ["call", "calls"], meeting: ["meeting", "meetings"], page: ["page", "pages"], mention: ["mention", "mentions"] } as const;

/** Null when it read nothing. */
export function readWords(read: ReadonlyArray<{ kind: keyof typeof KIND_WORDS }>): string | null {
  const parts = (Object.keys(KIND_WORDS) as Array<keyof typeof KIND_WORDS>)
    .map((k) => [k, read.filter((r) => r.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => (n === 1 ? `a ${KIND_WORDS[k][0]}` : `${n} ${KIND_WORDS[k][1]}`));
  if (!parts.length) return null;
  return `read ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}`;
}

export function madeWords(d: { how: "ai" | "quotes"; madeVia: "screen" | "tool" | "routine" }): string {
  if (d.madeVia === "routine") return "Made by a routine";
  if (d.how === "quotes") return "Started from a customer's words";
  return d.madeVia === "tool" ? "Drafted through a tool" : "Drafted by the studio";
}

/** Null when none was reported. */
export function costWords(usage: { cost_micro_usd?: number } | null | undefined): string | null {
  const micro = usage?.cost_micro_usd;
  if (typeof micro !== "number" || !Number.isFinite(micro) || micro < 0) return null;
  return `${(micro / 1_000_000).toFixed(2)} USD`;
}

export const SOURCE_REFUSE = {
  notSource: `That is not something in ${HEAD.name} the studio can read: a sent email, a live page or a post you can open.`,
  one: `Pick at most one thing from ${HEAD.name} to write from.`,
} as const;

export const POST_DRAFT_REFUSE = {
  accounts: "Choose where it goes first, so the studio writes for those networks.",
  accountGone: "One of those accounts is not connected any more: choose another.",
  voices: "Choose accounts of one voice: the company's, or your own.",
  agentOwn: "An assistant drafts only for the company's accounts.",
  empty: "Write what the post should say, or pick something to write from.",
  oneQuote: "Quote at most one customer in a post.",
  mention: "A post is drafted from your own material, never from a mention: someone else's words stay in the inbox. An email can quote one, with a link.",
  notPost: "No post you can change has that id: list_posts names them.",
  noSeries: "No series has that id: list_post_series names them.",
  noDay: (series: string) => `${series} has no day of the week, so it has no empty weeks to fill.`,
  notGap: (series: string) => `That day is not an empty week of ${series}.`,
  day: "Give the day as YYYY-MM-DD, with series_id.",
  weekFilled: "That week has a post now. Make it a post without a day, or discard it.",
  passed: "Its week has passed: make it a post and give it a new day.",
  notGapDraft: "This draft is not for a series' empty week: make it a post.",
} as const;

export const JOURNEY_DRAFT_REFUSE = {
  notEmail: "That is not an email of this journey.",
  withStart: "A journey's email follows on from the email before it: leave Start from out.",
  notJourneyDraft: "That draft was not written for a journey's email: make it an email, or a template.",
} as const;

export const BLOG_POST_DRAFT_REFUSE = {
  brief: "Write what the post should say.",
  briefLong: "Keep what the post should say under 2,000 characters.",
  postId: "A blog post draft becomes a new blog post, never words in one that exists: leave post_id out, or change a post's file in /swift/blog.",
  name: "The name is the new post's headline: give it as words, or leave it out to keep the drafted headline.",
} as const;

export const PAGE_DRAFT_REFUSE = {
  brief: "Write what the page is for.",
  briefLong: "Keep what the page is for under 2,000 characters.",
  blockBrief: "Write what this block should say.",
  blockBriefLong: "Keep what the block should say under 500 characters.",
  form: "Choose a live form, or none.",
  shape: "Shape it like a starter or a page you can open.",
  noPage: "No page has that id: list_pages names them.",
  noBlock: "That page's draft has no block with that id.",
  blockType: "The studio writes a hero, a heading, a text, columns or a button. Choose one of those.",
  blockInBuilder: "A block's draft is used in the page builder: open the page, and use it there.",
  blockQuotes: "A block's draft quotes no customer: add a quote block in the builder.",
  unsaved: "The page as it is open could not be read. Save it, then try again.",
} as const;

export const HELPER_REFUSE = {
  noWords: "That post has no words to fit yet.",
  network: (network: string) => `${network} is not one of the post's networks.`,
  stillLong: "The shorter words still came out too long: shorten them yourself.",
  changed: "The suggestion changed the link or added something the post does not say, so it was not used. Try again, or change it yourself.",
  malformed: "The suggestion did not come back in a shape that can be read. Try again.",
  none: "None of the suggestions passed the checks a title and a description must. Try again, or write them yourself.",
  pageEmpty: "Write the page first: there is nothing to suggest a title for.",
  failed: "Nothing could be suggested just now. Try again in a minute.",
} as const;

export const SUBJECT_REFUSE = {
  empty: "Write the email first: there is nothing to suggest subjects for.",
  campaign: "No email has that id: list_campaigns names them.",
  draft: "No draft of yours has that id: list_studio_drafts names them.",
  malformed: "The suggestions did not come back in a shape that can be read. Try again.",
  none: "None of the suggestions passed the checks a subject line must. Try again, or write one yourself.",
  failed: "Subject lines could not be suggested just now. Try again in a minute.",
} as const;

/** What is true, and what to do: never that a person signed in through Admin is not. */
export const SIGHTING_COPY = {
  checking: "Checking with Foxden Admin that you are here…",
  signed_out: "Your sign-in to Foxden Admin has ended in this browser, so the studio reads nothing as you. Sign in to Foxden Admin again, then come back.",
  not_confirmed: "Foxden Admin saw this browser but did not let the studio read as you: your suite sign-in here may have ended. Sign in to Foxden Admin again, then come back.",
  unreachable: "Foxden Admin did not answer, so the studio could not read as you. Reload the page in a minute.",
  openAdmin: "Open Foxden Admin",
  leftOut: "Foxden Admin did not confirm you are signed in in this browser: sign in to Foxden Admin again, then draft again",
} as const;

export const MATERIAL_COPY = {
  offered: {
    cape: "Cape offers a call only while the client's link to the suite is on, Cape's own rules let the call go to AI (transcripts and summaries on, its line and queues allowed, not held for review, the number not on Cape's do-not-send list), the call was with a customer, and its transcript is redacted.",
    recall: "Arctic offers a meeting only to a person who may open it in Arctic.",
    library: "Library offers a page only from a space whose managers let AI read it and that is not archived, and never a page marked internal or confidential.",
  },
  unavailable: { off: "is not read by the studio (Settings, Writing)", no_answer: "did not answer. Try again in a minute.", not_connected: "is not connected", not_allowed: "needs you signed in through Foxden Admin" },
} as const;

export const ROUTINE_LIMITS = { name: 80, titleHas: 60 } as const;

export const ROUTINE_REFUSE = {
  name: "Give it a name.",
  nameLong: `Keep the name under ${ROUTINE_LIMITS.name} characters.`,
  brief: "Say what it should write.",
  briefLong: `Keep what it should write under ${DRAFT_LIMITS.brief.toLocaleString("en-GB")} characters.`,
  when: "Say when it runs: monthly, weekly, or after a meeting.",
  day: "Choose a day from 1 to 28: not every month has a 29th.",
  weekday: "Choose a weekday from 1 (Monday) to 7 (Sunday).",
  time: "Give the time as HH:MM.",
  zone: (zone: string) => `${zone || "That"} is not a time zone ${HEAD.name} knows.`,
  titleHas: `Give the words a meeting's title must have, up to ${ROUTINE_LIMITS.titleHas} characters.`,
  cap: "Allow from 1 to 10 drafts a day.",
  material: "Say which material it reads: calls, meetings, and up to five pages.",
  pages: "Pick pages from Documents: list_studio_material names them.",
  tooManyPages: "Pick at most five pages.",
  start: "Start from a template, or the last email on a topic.",
  on: "Say true or false for on.",
  notFound: "No routine has that id: list_studio_routines names them.",
  manage: `Only its owner or a person who can manage ${HEAD.name} changes this routine.`,
  ownerOnly: `Only its owner changes what a routine reads, writes and when it runs, and only its owner runs it. A person who can manage ${HEAD.name} may switch it off or remove it.`,
  running: "It is running now. Its draft will be in Studio when it is done.",
  paused: "This routine is paused: its owner can no longer use the app.",
  aiOff: (why: string) => `AI is off, so routines are paused: ${why}`,
  makes: "Say what it makes: email, post or page.",
  postPlace: "Choose where its posts go, or a series to fill.",
  noWeekday: (series: string) => `${series} has no day of the week, so it has no empty weeks to fill.`,
  noSeries: "No series has that id: list_post_series names them.",
  form: "Choose a live form, or none.",
  startEmail: "Only an email routine starts from a template or the last email.",
} as const;

export const RUN_WORDS: Record<string, string> = {
  drafted: "Made a draft",
  "drafted:nothing_new": "Made a draft; nothing new to read since the last run",
  nothing_new: "Nothing new to read",
  skipped: "Skipped",
  "skipped:owner_gone": "Paused: its owner can no longer use the app",
  "skipped:switched_off": "Skipped: switched off",
  "skipped:series_full": "Nothing to draft: the series has a post each week for the next two weeks",
  "skipped:no_accounts": "Not drafted: none of its accounts is still connected",
  off: "Not drafted: drafting was off on the server",
  limit: "Not drafted: the day's limit was reached",
  failed: "Could not draft",
};
export const runWords = (run: { outcome: string | null; reason: string | null }) => (run.outcome ? (RUN_WORDS[`${run.outcome}:${run.reason}`] ?? RUN_WORDS[run.outcome] ?? run.outcome) : "Running");

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

export const zonePlace = (zone: string) => (zone.includes("/") ? zone.slice(zone.lastIndexOf("/") + 1).replace(/_/g, " ") : zone);

export function whenWords(schedule: { kind: string; day?: number; weekday?: number; time?: string; title_has?: string; daily_cap?: number }, zone: string, opts: { owner?: boolean } = {}): string {
  if (schedule.kind === "monthly") return `On the ${ordinal(schedule.day!)} of each month at ${schedule.time}, ${zonePlace(zone)} time`;
  if (schedule.kind === "weekly") return `Every ${WEEKDAYS[(schedule.weekday ?? 1) - 1]} at ${schedule.time}, ${zonePlace(zone)} time`;
  // The words a meeting's title must have are its owner's alone: they say which meetings the owner can open.
  if (opts.owner === false) return "After some of its owner's meetings";
  return `After a meeting whose title has "${schedule.title_has}", at most ${schedule.daily_cap} a day`;
}

export const ROUTINE_COPY = {
  description: "Each one makes a draft for its owner at its time and tells them. It never sends anything.",
  emptyReady: "A routine drafts by itself: the month's newsletter on the 1st, or a recap after a webinar. Each draft waits for you.",
  emptyOff: "Routines draft by themselves once drafting is switched on for this server. None are set up.",
  pausedOff: "Paused: drafting is not switched on for this server. Each runs again once it is.",
  ownerGone: "Paused: its owner can no longer use the app.",
  others: (owner: string) => `This is ${owner}'s routine: it drafts for ${owner} alone. Only its owner sees what it reads and writes, and its runs.`,
  othersManager: (owner: string) => `This is ${owner}'s routine: it drafts for ${owner} alone. Only its owner sees what it reads and writes, and its runs. You can switch it off or remove it; only ${owner} can change it, switch it on again or run it.`,
  noStandingGrant: `It could not read as you while you are away. In Foxden Admin, on your profile, open Your assistant connections and allow ${HEAD.name}'s routines to read as you. Until then it drafts nothing.`,
} as const;

export const PICTURE_LIMITS = { description: 1000 } as const;
export type PictureShape = "wide" | "square" | "tall" | "card" | "portrait" | "banner";

export const PICTURE_REFUSE = {
  empty: "Describe the picture.",
  long: `Keep the description under ${PICTURE_LIMITS.description.toLocaleString("en-GB")} characters.`,
  shape: "Say wide, square or tall.",
  refused: "The picture service would not make that picture. Describe it another way.",
  failed: "The picture could not be made just now. Try again in a minute.",
} as const;

export const PICTURE_COPY = {
  open: "Make a picture",
  title: "Make a picture",
  subtitle: "Kept in your pictures and put in the email.",
  describe: "Describe the picture",
  hint: "What it shows, its light and its mood. It has no words in it. The description becomes its alt text, which you can change.",
  shape: "Shape",
  shapes: [
    { value: "wide", label: "Wide" },
    { value: "square", label: "Square" },
    { value: "tall", label: "Tall" },
  ],
  shapeLabel: { wide: "Wide", square: "Square", tall: "Tall", card: "Card, 1.91:1", portrait: "Portrait, 4:5", banner: "Banner, 16:9" } as Record<PictureShape, string>,
  goes: { email: "Kept in your pictures and put in the email.", post: "Kept in your pictures and added to the post.", page: "Kept in your pictures and put on the page." } as const,
  make: "Make it",
  making: "Making it",
  chip: "Made with AI",
  idea: "Picture idea",
} as const;

export function aiAlt(description: string, say: boolean, max = 1000): string {
  const d = description.replace(/\s+/g, " ").trim();
  if (!say) return d.slice(0, max);
  const end = " Made with AI.";
  return `${d.replace(/[\s.]+$/, "").slice(0, Math.max(0, max - end.length - 1))}.${end}`;
}

/** Never a stop: servers' rules differ. */
export function aiPictureAdvice(pictures: ReadonlyArray<{ madeByAi?: boolean; alt: string }>): string | null {
  const made = pictures.filter((p) => p.madeByAi);
  if (!made.length) return null;
  const said = made.every((p) => /Made with AI\.\s*$/.test(p.alt));
  return `${made.length === 1 ? "This picture was" : "These pictures were"} made with AI. Many Mastodon servers, mastodon.social among them, ask you to say so.${said ? (made.length === 1 ? " Its description says so." : " Their descriptions say so.") : ""}`;
}

export const STUDIO_CAPS = {
  draft: { perHour: DRAFT_LIMITS.perHour, perDay: 100 },
  subjects: { perDay: 100 },
  picture: { perDay: 20 },
  helper: { perHour: 60, perDay: 200 },
  reply: { perHour: 20, perDay: 100 },
  summary: { perDay: 20 },
  outreach_line: { perHour: 300, perDay: 1_000 },
  /** Billed to the mailbox's owner. */
  reply_sort: { perDay: 500 },
  /** A person's drafts and translations together stay under the drafts' numbers (`SHARED_CAPS` in `./caps.ts`). */
  translate: { perHour: DRAFT_LIMITS.perHour, perDay: 100 },
} as const;

export const CAP_REFUSE = {
  helper: (window: "hour" | "day", max: number) => (window === "hour" ? `That is ${max} suggestions in an hour. Try again in a few minutes.` : `That is ${max} suggestions today, the most one person asks for in a day. Try again tomorrow.`),
  draft: (window: "hour" | "day", max: number) => (window === "hour" ? DRAFT_REFUSE.rate : `That is ${max} drafts today, the most one person makes in a day. Try again tomorrow.`),
  subjects: (_window: "hour" | "day", max: number) => `That is ${max} suggestions today, the most one person asks for in a day. Try again tomorrow.`,
  picture: (_window: "hour" | "day", max: number) => `That is ${max} pictures today, the most one person makes in a day. Try again tomorrow.`,
  reply: (window: "hour" | "day", max: number) =>
    window === "hour" ? `That is ${max} suggested answers in an hour, the most one person asks for. Try again in a while, or write it yourself.` : `That is ${max} suggested answers today, the most one person asks for in a day. Try again tomorrow, or write it yourself.`,
  summary: (_window: "hour" | "day", max: number) => `That is ${max} summaries today, the most one person asks for in a day. Try again tomorrow.`,
  outreach_line: (window: "hour" | "day", max: number) =>
    window === "hour" ? `That is ${max} first lines in an hour, the most one person asks for. Try again in a while, or write them yourself.` : `That is ${max} first lines today, the most one person asks for in a day. Try again tomorrow, or write them yourself.`,
  reply_sort: (_window: "hour" | "day", max: number) => `That is ${max} replies sorted today, the most one mailbox's owner is billed for in a day. The rest wait unsorted until tomorrow.`,
  translate: (window: "hour" | "day", max: number) =>
    window === "hour" ? DRAFT_REFUSE.rate : `That is ${max} drafts and translations today, the most one person makes in a day. Try again tomorrow, or start from a copy and write it yourself.`,
} as const;

const named = (found: readonly string[]) => (found.length === 1 ? `a placeholder: ${found[0]}` : `placeholders: ${found.slice(0, -1).join(", ")} and ${found.at(-1)}`);
export const PLACEHOLDER_WORDS = {
  email: (found: readonly string[]) => `The email still has ${named(found)}. Fill ${found.length === 1 ? "it" : "them"} in or take ${found.length === 1 ? "it" : "them"} out before it goes.`,
  post: (found: readonly string[]) => `The post still has ${named(found)}. Fill ${found.length === 1 ? "it" : "them"} in or take ${found.length === 1 ? "it" : "them"} out.`,
  page: (found: readonly string[]) => `The page still has ${named(found)}. Fill ${found.length === 1 ? "it" : "them"} in or take ${found.length === 1 ? "it" : "them"} out before it goes live.`,
} as const;
