import { HEAD } from "@/lib/brand/head";

/** Client-safe. */

export const SOURCE_STATE_WORDS = {
  on: "On",
  off: "Off",
  needsSetup: "Needs setting up",
  waiting: (until: string) => `Waiting until ${until}`,
  failing: (since: string) => `Not answering since ${since}`,
  failingNever: "Not answering",
  stoppedToday: "Stopped for today",
} as const;

export const SOURCES_COPY = {
  title: "Sources",
  description: `Where ${HEAD.name} listens, and what it cannot hear.`,
  open: "Scheduled sources",
  openAside: "Commercial providers collect their own data and charge for searches.",
  lede: "Choose public feeds, connected accounts or a data provider. Each service has its own terms.",
  own: "Your own channels",
  bought: "Bought data",
  cannot: `What ${HEAD.name} cannot hear`,
  every: (minutes: number) => (minutes % 60 === 0 && minutes >= 60 ? `Read every ${minutes / 60 === 1 ? "hour" : `${minutes / 60} hours`}` : `Read about every ${minutes} minutes`),
  neverRead: "Not read yet.",
  noItems: "Nothing is read until there is a watch item.",
  readNow: "Read now",
  readNowAsked: "Asked: it is read within a minute.",
  setUp: "Set up",
  theirTerms: "Their terms",
  on: (label: string) => `${label} is on.`,
  off: (label: string) => `${label} is off.`,
  stoppedToday: `Stopped for today at 20,000 mentions; it starts again at midnight UTC.`,
  found: (n: number) => (n === 1 ? "1 new" : `${n} new`),
  gdeltCredit: "Found through the GDELT Project",
  gdeltUrl: "https://www.gdeltproject.org/",
  blueskyNoAccount: `Bluesky sometimes turns search off for apps that are not signed in; connect the company's Bluesky to read it reliably.`,
} as const;

/** Always drawn on Sources and answered by list_listening_sources, word for word. */
export const CANNOT_HEAR: ReadonlyArray<{ what: string; why: string; marks?: readonly string[] }> = [
  {
    what: "X without search access",
    marks: ["x"],
    why: "Enable X search through your posting service or choose X in Social search. Both keep links only.",
  },
  {
    what: "Other people’s posts without a search provider",
    marks: ["instagram", "tiktok", "facebook", "linkedin"],
    why: `Social search can find public LinkedIn posts and TikTok videos through a data provider. Instagram and Facebook coverage is limited to connected accounts.`,
  },
  { what: "Comments on personal LinkedIn profiles", marks: ["linkedin"], why: "LinkedIn closed that permission to new apps." },
  { what: "Instagram tags without permission", marks: ["instagram"], why: "Connect a company account through a posting service with permission to read these tags." },
  {
    what: "YouTube",
    marks: ["youtube"],
    why: "Its API allows 100 searches a day, keeps stored data to 30 days, and forbids adding up data across channels that do not share an owner, which is what share of voice does.",
  },
  {
    what: "Reviews outside the selected listings",
    why: "Use External reviews for Google, Trustpilot, G2 and app stores. Your posting service may also read reviews on your own accounts.",
  },
  { what: "Private groups, chats, newsletters and message text", why: "For supported company accounts a private message adds a link only. Read it in the posting service." },
];

export const SOURCE_REFUSE = {
  unknown: "That is not one of the sources.",
  readNowSoon: (minutes: number) => `It was read a moment ago. It can be read again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
  readNowOff: "Turn it on first.",
  server: "Add a server under Listening, Sources, Mastodon before turning it on.",
  feed: "Add an HTTPS feed under Listening, Sources, Feeds before turning it on.",
  readNowNoItems: "In Listening, Watch list, turn on an item with a term this source can search.",
  readNowWaiting: `It asked ${HEAD.name} to wait: it is read again once its time has passed.`,
  readNowStopped: "It stopped for today at 20,000 mentions; it starts again at midnight UTC.",
  readNowBusy: "It is being read now.",
  notHere: "That source is set up on its own card.",
} as const;

export const FEED_COPY = {
  setUpTitle: "Feeds",
  setUpLine: "The RSS and Atom feeds to read: a trade magazine, a blog, a forum's feed. Each one is checked when you add it.",
  address: "The feed's address",
  addressHint: "Its https address, such as https://warehouse-weekly.example/feed.",
  add: "Add the feed",
  added: (title: string) => `Added ${title}.`,
  turnedOn: "Feeds are on.",
  removed: "Removed. What it brought stays.",
  none: "No feeds yet.",
  kept: "Kept from each story: its title, its link, its publisher's name and at most 300 characters of its summary.",
  states: { ok: "Read", failing: "Not answering", not_a_feed: "Not a feed" } as const,
} as const;

export const FEED_REFUSE = {
  reddit: "Reddit's feeds are not read here: Reddit is read only through the company's own Reddit app, which Reddit approves first.",
  address: "Enter the feed's https address.",
  https: `${HEAD.name} reads feeds over https only: use the feed's https address.`,
  already: "That feed is already on the list.",
  tooMany: "A list holds at most 50 feeds.",
  notFeed: "That address is not an RSS or Atom feed.",
  unreachable: (why: string) => `That feed could not be read: ${why}`,
  rights: (words: string) => `That feed's publisher does not allow its stories to be reused: "${words}"`,
  notFound: "That feed is not on the list.",
} as const;

export const TRY_COPY = {
  title: "Try these words",
  line: "What the last seven days would have found, read once from the sources that can look back a week. Nothing is kept.",
  button: "Try these words",
  again: "Try again",
  trying: "Reading…",
  noTerms: "Add a word that counts first.",
  found: (n: number, sources: string) => `Would have found about ${n} in seven days on ${sources}.`,
  none: (sources: string) => `Nothing in the last seven days on ${sources}.`,
  ruledOut: (phrase: string, n: number) => `${phrase} ruled out ${n}`,
  noSources: "None of the sources that can look back a week is on.",
  noAnswer: "None of the sources answered. Try again in a moment.",
  notNow: (labels: string) => `${labels} was asked a moment ago and is left out of this try. Try again in a few seconds.`,
  slow: "Try these words is used at most 6 times a minute. Wait a moment.",
  slowInstall: "Try these words is used at most 60 times an hour here. Try again later.",
  failed: (label: string) => `${label} did not answer.`,
  matched: "Matched",
  gdelt: "News stories found through the GDELT Project",
} as const;

export const MASTODON_COPY = {
  setUpTitle: "Mastodon servers",
  setUpLine: "The servers whose hashtag timelines are read. Each server sets its own rules: they are shown when you save.",
  server: "A server",
  serverHint: "Its address, such as mastodon.social. Press Enter or Add.",
  companyServer: "The company account's server",
  addCompany: (host: string) => `Add ${host}, the company account's server`,
  none: "No servers yet: hashtags are read from the servers on this list.",
  save: "Save the servers",
  saved: (n: number) => (n === 1 ? "Saved: 1 server." : `Saved: ${n} servers.`),
  reads: (servers: readonly string[]) => `Reads ${servers.length === 1 ? servers[0] : `${servers.slice(0, -1).join(", ")} and ${servers.at(-1)}`}.`,
  rulesOf: (title: string) => `${title}: its rules`,
  noRules: "This server publishes no rules.",
  notMastodon: (host: string) => `${host} did not answer as a Mastodon server.`,
  tooMany: "A list holds at most 10 servers.",
  noServer: "Enter a server's address, such as mastodon.social.",
  needsPermission: "Searching words needs one more permission: reconnect the company's Mastodon account on Social accounts. Hashtags are read meanwhile.",
  noAccount: "Words are searched through the company's Mastodon account: connect one on Social accounts to search. Hashtags are read meanwhile.",
  noSearch: "This server does not offer search; only hashtags are read here.",
  otherServers: "Deletions are checked on Mastodon servers; posts from other fediverse servers (GoToSocial, Pleroma, Misskey) are not checked, and lose their words at the end of the keeping period.",
} as const;

export const REDDIT_COPY = {
  setUpTitle: "Set up Reddit",
  setUpLine: "Reddit approves every app before it reads anything, and asks a business for an agreement. Set up your own app once you have both.",
  approval: "Reddit's approval",
  approvalWords: "\"You must request access and get explicit approval before accessing any Reddit data through our API.\"",
  approvalLink: "https://support.reddithelp.com/hc/en-us/articles/42728983564564",
  agreement: "An agreement for a business's use",
  agreementWords: "Reddit's Data API Terms ask for a separate agreement for any use by a business or on behalf of a business.",
  agreementLink: "https://redditinc.com/policies/data-api-terms",
  clientId: "The app's client ID",
  clientIdHint: "From Reddit's app preferences, under the app's name.",
  secret: "The app's secret",
  secretHint: "It is never shown again.",
  secretKept: "A secret is kept. Leave this empty to keep it.",
  username: "The Reddit username the app is registered to",
  usernameHint: "Reddit's rules put it in every request the app makes, as /u/<username>.",
  subreddits: "Subreddits to read",
  subredditsHint: "Empty: all of Reddit. Press Enter after each, without r/.",
  approved: "Reddit has approved this app and we have its agreement for this use",
  save: "Check and save",
  saved: "Reddit answered: the app works. Reddit is on.",
  savedAgain: "Reddit answered: the app works.",
  never: "Reddit's posts are kept 48 hours and never sent to the AI.",
} as const;

export const REDDIT_REFUSE = {
  clientId: "Enter the app's client ID, as Reddit shows it.",
  secret: "Enter the app's secret.",
  username: "Enter the Reddit username the app is registered to (letters, digits, - and _).",
  subreddit: (s: string) => `"${s}" is not a subreddit's name (letters, digits and _).`,
  subreddits: "At most 20 subreddits.",
  approved: "Tick that Reddit has approved this app and that you have its agreement: the app reads nothing before then.",
  refused: (detail: string) => `Reddit did not accept this app: ${detail}`,
  notSetUp: "Set up Reddit first: its app, its approval and its agreement.",
} as const;

/** Never the app's name typed out. */
export const SIGNATURE_HEADER = "x-growth-signature";

export const PROVIDER_COPY = {
  title: "Bought data",
  line: "Data providers you buy from, plugged in: each posts what it found to a door of its own.",
  none: "No data provider is plugged in. A provider your company holds a licence with can post X and other closed networks' mentions here.",
  add: "Add a data provider",
  addTitle: "Add a data provider",
  addLine: "The app makes a door for the provider and a secret to sign with. The licence is your company's: the app resells nothing.",
  name: "The provider's name",
  termsUrl: "The address of its terms",
  licence: "We hold a licence from this provider to use its data this way",
  keepHours: "Keep its words for (hours)",
  keepHoursHint: (max: number) => `How long its terms let the words be kept, at most ${max} hours (the setting on Settings, Listening).`,
  sendsToAi: "Its terms allow sending its data to an AI model",
  items: "Watch items its mentions with no words count for",
  itemsHint: "Empty: every watch item that is on.",
  addSave: "Make the door",
  doorTitle: "The door is ready",
  doorLine: "Give the provider the address and the secret, and have it sign each batch as below.",
  address: "Address",
  secret: "Secret",
  secretOnce: "Shown once and never again: copy it now and keep it with the provider's settings.",
  signing: `Sign each batch: ${SIGNATURE_HEADER}: t=<unix seconds>,v1=<HMAC-SHA256 of "<t>.<body>" with the secret, in hex>. At most 100 mentions a batch, 60 batches a minute.`,
  shape: "What it posts",
  received: (n: number) => `Last received ${n === 1 ? "1 mention" : `${n} mentions`}`,
  nothingYet: "Nothing received yet",
  noWords: "Its provider passes on no words. Open it to read it.",
  terms: "Their terms",
  remove: "Remove",
  removeTitle: (name: string) => `Remove ${name}?`,
  removeLine: "Its door refuses from now on and its secret is deleted. What it sent stays.",
  removed: "Removed. Its door refuses from now on.",
  example: JSON.stringify(
    { batch_id: "b-2026-12-04-0001", mentions: [{ id: "x:1864201927", url: "https://x.com/someone/status/1864201927", network: "x", published_at: "2026-12-04T08:10:00Z", words: null, title: null, lang: "en", author: { name: null, handle: "@someone", key: "x:12345" }, reach: { likes: 3 } }] },
    null,
    2,
  ),
} as const;

export const PROVIDER_REFUSE = {
  name: `Enter the provider's name, at most 60 characters.`,
  termsUrl: "Enter the address of the provider's terms (http or https).",
  licence: "Tick that your company holds a licence from this provider for this use.",
  keepHours: (max: number) => `Keep its words between 1 and ${max} hours.`,
  items: "Choose watch items from the watch list.",
  notFound: "That data provider does not exist.",
} as const;

/** A provider's that passed on none while it is kept, else they have gone. */
export const noWordsLine = (source: string, wordsUntil: Date, wordsGone: string, now: Date = new Date()): string =>
  source.startsWith("provider:") && wordsUntil.getTime() > now.getTime() ? PROVIDER_COPY.noWords : wordsGone;
