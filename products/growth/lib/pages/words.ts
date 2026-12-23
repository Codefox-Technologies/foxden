import { HEAD } from "@/lib/brand/head";
import { DEAD_LINK } from "@/lib/public/dead-link";
import { waitingWords } from "@/lib/outward/words";

/** Client-safe (no database, no server import). */

type Tone = "neutral" | "quiet" | "accent" | "info" | "success" | "warning" | "danger";

export const PAGE_REFUSE = {
  noName: "Name the page.",
  notFound: (id: string) => `No page has the id "${id}": list_pages, or the Pages page, names them.`,
  archived: "This page is archived. Bring it back first.",
  slug: "A page's address is 1 to 60 lower-case letters, digits and hyphens, and starts and ends with a letter or a digit.",
  taken: (slug: string, host: string) => `The address ${slug} is taken on ${host}. Choose another.`,
  live: "Unpublish the page before you change its address: people may have it already.",
  stale: "Someone changed this page since you opened it. Your changes are still here: copy what you need, then reload.",
  homeNeedsDomain: "A home page needs one of your own addresses: choose a domain first.",
  homeTaken: (host: string, name: string) => `${host} already has a home page: ${name}.`,
  noDomain: (id: string) => `No address has the id "${id}": list_page_domains, or Settings, Websites, names them.`,
  domainRemoved: (host: string) => `${host} was removed from your addresses. Choose another.`,
  domainIsLinks: (host: string) => `${host} is an address for short links. Choose another address for the page.`,
  domainIsBlog: (host: string) => `${host} is the blog's address. Choose another address for the page.`,
  oneSource: "Start from a starter, a page to copy, or a document: one of them.",
  starter: (ids: readonly string[]) => `There is no starter called that. The starters are: ${ids.join(", ")}.`,
  guide: "No guide that is not archived has that id: list_guides, or the Guides page, names them.",
  changed: "This page changed since you opened it. Look at it again.",
  cannotGoLive: (first: string) => `This page cannot go live yet: ${first.replace(/\.$/, "")}.`,
  waitsAlready: "This page already waits for a person.",
  nothingNew: "The draft is the same as the live page: there is nothing to publish.",
  personOnly: "Only a person can publish what a tool asked to publish.",
  noLongerWaiting: "This is no longer waiting: someone answered it, or the page was archived.",
  sayWhy: "Say why, so whoever asked can put it right.",
  noVersion: (n: number | string) => `This page has no version ${n}.`,
} as const;

export const PAGE_STATE_COPY = {
  draft: { label: "Draft", tone: "quiet" },
  live: { label: "Live", tone: "success" },
  changed: { label: "Live with changes", tone: "info" },
  waiting: { label: waitingWords(true), tone: "warning" },
  archived: { label: "Archived", tone: "quiet" },
} as const satisfies Record<string, { label: string; tone: Tone }>;
export type PageState = keyof typeof PAGE_STATE_COPY;
export const TAKEN_DOWN = "Taken down";

export const PAGE_GONE = { title: "There is no page here", body: "The address may be mistyped, or the page was taken down." } as const;
export const TOO_MANY = { title: "Too many requests from here", body: "Wait a minute, then open it again." } as const;

export const PAGE_RESULTS_WORDS = [
  "Views count each time the page was opened. One person opening it three times is three views; we do not tell visitors apart, and nothing is stored in their browser.",
  "Programs we recognise (search engines, link previews) are not counted. Ones that pass as a browser are, and one computer can add up to 60 views a minute: a view is an opening, not a person.",
  "Sign-ups are people who filled in the form on this page. Confirmed: they also clicked the link in the email.",
  "Per 100 views: sign-ups for every 100 views in the same days.",
  "Days run midnight to midnight UTC.",
] as const;

export const PAGES_EMPTY = {
  title: "No pages yet",
  hint: "Make a page of your own: an address people can open on a phone, with a sign-up form that makes subscribers.",
  action: "Make your first page",
} as const;

export const UNTITLED_PAGE = "Untitled page";

export const DOMAIN_REFUSE = {
  manage: (app: string, what: "add" | "remove") => `Only a person who can manage ${app} can ${what} an address.`,
  only: "Give the address only, such as go.example.com.",
  number: "Use a name such as go.example.com, not an address made of numbers.",
  apex: (given: string) => `Use a subdomain such as go.${given}: a page address needs one of its own.`,
  ours: (host: string, app: string) => `${host} is where ${app} runs. Choose an address of your own.`,
  taken: (host: string) => `${host} is already added.`,
  limit: (max: number) => `This server holds at most ${max} addresses.`,
  off: "This server's front door cannot take addresses of your own yet.",
  notFound: (id: string) => `No address has the id ${id}.`,
  inUse: (host: string, names: string[]) => `Move or archive the pages on ${host} first: ${names.join(", ")}.`,
  /** A printed address must keep working until the link is off or moved. */
  linksOn: (host: string, codes: string[]) =>
    `These links are shown on ${host}: ${codes.length > 2 ? `${codes.slice(0, 2).join(", ")} and ${codes.length - 2} more` : codes.join(" and ")}. Turn them off or move them first.`,
  frontDoorManage: `Only a person who can manage ${HEAD.name} can choose an address's front door.`,
  frontDoorNotLinks: (host: string) => `${host} serves pages, so it has no front door. Only an address for short links has one.`,
  frontDoorNotLive: (name: string) => `${name} is not live. A front door is a link that is live now.`,
  frontDoorNoLink: (id: string) => `No short link has the id ${id}.`,
  serves: "An address is for pages or for short links.",
  blog: (host: string) => `Move the blog off ${host} first, on Blog settings.`,
} as const;

export const DOMAIN_STATE_COPY = {
  pending: { label: "Not pointing here yet", tone: "warning" },
  ready: { label: "Ready", tone: "success" },
  failing: { label: "Not reaching", tone: "danger" },
} as const;

export const DOMAIN_COPY = {
  off: "Pages use this server's own address. Addresses of your own need this server's front door to fetch their certificates, and this server's does not yet.",
  rule: "Use a subdomain such as go.yourcompany.com.",
  empty: (prefix: string) => `Pages live at ${prefix}... until you add an address of your own.`,
  served: "Served over https",
  servesPages: "Pages live at its addresses, such as go.yourcompany.com/spring-open-day.",
  servesLinks: "Short links answer at its root, such as l.yourcompany.com/open-day. Nothing else is served there.",
  servesChip: { pages: "Pages", blog: "The blog", links: "Short links" },
  linksShown: (n: number) => (n === 1 ? "1 link shown on it" : `${n} links shown on it`),
  frontDoorLine: (host: string) => `Where people go who open ${host} alone.`,
  frontDoorNone: "None (people who open the address alone are told nothing is there)",
  servesBlog: "Serves the blog",
} as const;

export const LINK_REFUSE = {
  noName: "Name the link.",
  where: "Give where the link goes: one of your pages, or an https address.",
  both: "A link goes to one place: a page or an address, not both.",
  notHttps: (value: string) => `${value} is not an https address.`,
  noPage: (id: string) => `No page has the id ${id}.`,
  archivedPage: "That page is archived. Bring it back first, or choose another.",
  taken: (code: string) => `The code ${code} is taken. Choose another.`,
  code: "A code is 3 to 40 lower-case letters, digits and hyphens.",
  live: "Turn the link off before you change where it goes: people may have it already.",
  changed: "The link changed after you looked at it: look at where it goes again, then turn it on.",
  liveAlready: "It is live already.",
  waits: "This link already waits for a person.",
  personOnly: "Only a person can turn on what a tool asked for.",
  sayWhy: "Say why, so whoever asked can put it right.",
  noLongerWaiting: "This link no longer waits for a person.",
  notFound: (id: string) => `No short link has the id ${id}.`,
  noDomain: (id: string) => `No address has the id ${id}: list_page_domains, or Settings, Websites, names them.`,
  domainRemoved: (host: string) => `${host} was removed from your addresses. Choose another.`,
  addressRemoved: "Its address was removed: choose another before turning it on.",
  endBad: "Give when it ends as a date and time, such as 2027-01-31T18:00:00Z.",
  endSoon: "An end must be at least a minute from now.",
  endFar: "An end must be within five years.",
  afterNeedsEnd: "Give when it ends first: where it sends people after only counts once it has an end.",
  endLater: "Turn it off first: people may be relying on when it ends.",
  ended: "Its end has passed: move the end later, or take it away, before turning it on.",
  passwordRule: "A link's password is 12 to 256 characters.",
  passwordName: "Choose a password that is not the link's code or its name.",
  passwordAway: "Turn it off first: taking the password away opens it to anyone with the address.",
  tagLong: (max: number) => `Keep each tag to ${max} characters.`,
  tagsMany: (max: number) => `A link takes at most ${max} tags.`,
  countriesFlag: "Say true or false for whether to look up countries.",
  countriesLive: "Turn it off first: looking up countries again collects more than people were told when it went live.",
} as const;

/** In the company's look, never a word of Growth's. */
export const SHORT_LINK_GONE = { title: DEAD_LINK.title, body: DEAD_LINK.body("shared") } as const;

export function WALL_GAP(who: string, why: "gone" | "waiting" | "withdrawn" | "archived"): string {
  const name = who || "The customer";
  if (why === "withdrawn") return `${name} withdrew this testimonial: it is not shown.`;
  if (why === "waiting") return `${name} has not agreed to this testimonial yet: it is not shown.`;
  if (why === "archived") return `${name}'s contact is archived: their testimonial is not shown.`;
  return "This testimonial is no longer here: it is not shown.";
}

export const LINK_CLICK_WORDS = {
  notes: [
    "A click counts each time the link was opened. One person opening it twice is two clicks; nothing is kept about who clicked: no address, no browser.",
    "Country is the country the click's address belongs to, looked up in a file on this server, then the address is dropped. A link set not to look up countries has none.",
    "Where from is the site the link was clicked on. Apps, email, scans and typed addresses send none.",
    "Scanned counts openings from the QR code. A scan's address shared on counts as a scan too.",
    "An iPad says it is a computer, so it is counted as one.",
    "Programs that say what they are are left out. Ones that pass as a browser are counted, such as some mail security programs that open a link before a person does.",
    "Days run midnight to midnight UTC.",
  ],
  from: { none: "No referrer", other: "Other sites" } as Record<string, string>,
  device: { phone: "Phone", tablet: "Tablet", computer: "Computer", unknown: "Not known" } as Record<string, string>,
  via: { qr: "Scanned", link: "Opened as a link" } as Record<string, string>,
  country: { unknown: "Not placed" } as Record<string, string>,
  countriesOff: "Countries are not looked up for this link.",
} as const;

export const LINK_COUNTRY_WORDS = {
  label: "Do not look up countries",
  off: "The country a click's address belongs to is looked up in a file on this server, and the address dropped.",
  on: "A click's address is never looked up: no countries are counted for this link.",
  onLive: "A click's address is never looked up. To look countries up again, turn the link off first.",
} as const;

export const SHORT_LINK_ENDED = { title: DEAD_LINK.title, body: DEAD_LINK.body("shared") } as const;

/** Nothing on it names or hints at where the link goes. */
export const LINK_PASSWORD = {
  title: "This link needs a password",
  body: "Ask whoever shared it for the password.",
  label: "Password",
  button: "Continue",
  wrong: "That is not the password.",
  closed: "Too many wrong tries. Try again tomorrow.",
  hint: "A password keeps the address from working for anyone who finds it without the password: a printed invitation shared beyond its guests, a link posted somewhere public. It does not hide the page it leads to: anyone who gets through can share that page's own address. For something private, put it where people sign in.",
} as const;

export const LINKS_EMPTY = {
  title: "No short links yet",
  hint: "Short links count clicks and send people on: for a flyer, a post, a QR code.",
  action: "Make a short link",
} as const;

export const PERSONALISE_WORDS = {
  yesSlot: (who: "known" | "topic") => (who === "topic" ? "Visitors you know who are on the topic see" : "Visitors you remember and have joined see"),
  noSlot: "Everyone else sees",
  emptySlot: "Nothing here yet: add a heading, text, a picture, a button or a quote.",
  audience: "Who sees the first slot",
  known: { label: "Anyone we remember and have joined", hint: "Visitors a site of yours remembers, once a sign-up or an email link has joined them to a contact." },
  topic: { label: "People on a topic", hint: "Of those, the ones subscribed to one topic, such as your newsletter." },
  topicLabel: "Topic",
  noTopic: "Choose a topic",
  insight:
    "Visitors see one slot, chosen on our side. The other slot's words are never sent to their browser. People we don't remember, who said no, who asked us to stop, and all programs see the plain slot.",
  insightSource: "How personalised blocks work",
} as const;

export const PAGE_TEST_REFUSE = {
  notFound: (id: string) => `No page test has the id "${id}": get_page_test names a page's test.`,
  noPage: (id: string) => `No page has the id "${id}": list_pages, or the Pages page, names them.`,
  archived: "This page is archived. Bring it back first.",
  openAlready: "This page already has a test that has not ended. End it first, or work on that one.",
  nameLong: "Keep the test's name under 120 characters.",
  labelLong: "Keep a variant's label under 60 characters.",
  noteLong: "Keep the note under 500 characters.",
  reasonLong: "Keep the reason under 300 characters.",
  autoWord: "auto_promote is true or false.",
  autoOnByTool: "Only a person turns on making the clear leader the page by itself, on the page's Test card. A tool may turn it off.",
  letter: "Name a variant by its letter: A, B, C or D.",
  inOrder: (before: string) => `Add variant ${before} first: variants go in order, A to D.`,
  keepTwo: "A test has at least two variants, A and B. Take out C or D, or end the test.",
  lastFirst: "Take out the last variant first.",
  noVariant: (letter: string) => `This test has no variant ${letter}.`,
  aIsThePage: "Variant A is the page's own draft: change its file in /swift/pages, or in the editor's A tab.",
  frozen: "This test has started: its variants are frozen as they went live. End it to change them, then start a new one.",
  weight: "A weight is a whole percent from 0 to 100.",
  weightWhole: "While a test runs its split changes whole: give every variant's weight at once (update_page_test's weights), adding up to 100.",
  split: (letters: readonly string[]) => `Give every variant's weight (${letters.join(", ")}) as a whole percent; together they must add up to 100, with at least one above 0.`,
  ended: "This test has ended. Start a new one on the page.",
  runningAlready: "This test is already running.",
  notLive: "The page is not live, so a test on it would serve nothing (and publishing it ends a running test). Publish the page first, then start the test.",
  waitsAlready: "A tool's ask already waits on this test: a person answers it first.",
  askWaitsVariants: "A tool's ask to start this test waits for a person, with its variants as they were asked: release it or send it back before changing them.",
  notFrozen: (letter: string) => `Variant ${letter} was not kept when the start was asked, so the test cannot start as it was asked. Send the ask back.`,
  changed: "This test changed since you looked at it. Look at it again.",
  variantStops: (letter: string, why: string) => `Variant ${letter}: ${why.charAt(0).toLowerCase()}${why.slice(1)}`,
  notPromotable: "Only a running test, or one ended with the page kept as it was, can have a variant made the page.",
  neverRan: "This test ended before it started: none of its variants ever went live, so none is made the page.",
  stopped: (letter: string) => `Variant ${letter} is stopped (its weight is 0), so it is never made the page. Give it a weight again first, or make another variant the page.`,
  personOnly: "Only a person can release what a tool asked for, or send it back.",
  noLongerWaiting: "This is no longer waiting: someone answered it, or the test ended.",
  sayWhy: "Say why, so whoever asked can put it right.",
  nothingToUndo: "This test made no variant the page, or that was undone already.",
  undoOwnByPerson: "A person made this variant the page, so only a person undoes it, on the page's Test card. A tool may undo only what the test did by itself.",
  movedOn: "The page has changed since the variant was made the page: a person published it since, so nothing is undone under them.",
  otherOpen: "This page has a newer test that has not ended, and this would change what is live under it. End that test first.",
} as const;

/** Never "winner". */
export const PAGE_TEST_WORDS = {
  card: "A/B test",
  none: "Try two versions of this page against each other: its visitors are split between them, and the sign-ups each gets are counted.",
  start: "Start a test",
  states: { draft: { label: "Draft", tone: "quiet" }, running: { label: "Running", tone: "info" }, ended: { label: "Ended", tone: "quiet" } } as const,
  ended: {
    kept: "Ended. The page stayed as it was.",
    promoted: (l: string) => `Ended: ${l} was made the page.`,
    auto: (l: string) => `Ended: ${l} was made the page by itself, once the result was clear.`,
    published: "Ended when the page was published: every visitor gets what was published.",
  },
  publishEnds: "Publish ends the test: every visitor gets this version, and the test's figures stay on the page.",
  undone: "The page was put back as it was before.",
  pageOff: "Publish the page first, then start the test: a test on a page that is not live would serve nothing.",
  endsWithIt: "Its running A/B test ends too, with the page kept as it was.",
  noForm: (letters: readonly string[]) => `${letters.join(" and ")} ${letters.length === 1 ? "has" : "have"} no sign-up form: ${letters.length === 1 ? "it" : "they"} will read zero sign-ups however well ${letters.length === 1 ? "it does" : "they do"}.`,
  howSplit:
    "Each view goes to one variant by its weight. A visitor a site of yours remembers stays on one variant; anyone else stays on theirs for the day, and may see the other on another day, from another address, or after clearing their browser. Nothing is stored about them to do it.",
  uneven: "The split is a draw for each view, not a rotation, so the counts are rarely exactly the weights.",
  exact: "A sign-up counts for the variant its form was drawn on, while the test runs; after it ends, sign-ups count for the page alone. On a form that asks for a confirming click, only confirmed sign-ups are counted, in the figures and the finding alike.",
  autoLabel: "Make the clear leader the page by itself",
  autoSays: (on: boolean) => (on ? "Once the result is clear, the leader becomes the page by itself (the switch is on)." : "The leader becomes the page only when a person makes it so (the switch is off)."),
  autoHint:
    "Once one variant is ahead of every other with 95% confidence, with at least 20 sign-ups (confirmed ones, on a form that asks for a confirming click) and every variant 100 views, it becomes the page. You are told, and can undo it with one press.",
  findingSource: "Worked out from the counts: exact intervals at 95%",
  splitNotOffered: (weights: readonly number[]) => `The split now is ${weights.join(" / ")}, which none of these choices offers. Pick one to change it.`,
  oneRunning: (letter: string) => `Only ${letter} is still running (every other variant's weight is 0), so there is nothing to compare: give another variant a weight to compare them again.`,
  askTitle: (who: string, action: "start" | "promote", letter: string | null, page: string) => (action === "start" ? `${who} asks to start a test on ${page}` : `${who} asks to make ${letter} the page ${page}`),
  askBody: "It waits for you: release it, or send it back with a reason.",
  releasedTitle: (who: string, action: "start" | "promote", letter: string | null, page: string) => (action === "start" ? `${who} started the test on ${page}, as you asked` : `${who} made ${letter} the page ${page}, as you asked`),
  releasedBody: "It is live now.",
  releaseRefusedTitle: (who: string, action: "start" | "promote", letter: string | null, page: string) => (action === "start" ? `${who} could not start the test on ${page}` : `${who} could not make ${letter} the page ${page}`),
  sentBackTitle: (who: string, action: "start" | "promote", page: string) => `${who} sent back your ask to ${action === "start" ? "start the test" : "change"} ${page}`,
  /** It froze A as what was live before. */
  publishedSinceTitle: (page: string) => `Your ask to start the test on ${page} was closed`,
  publishedSince: "The page was published since this was asked, so its variant A is no longer what is live. Ask again to test against the page as it is now.",
  autoTitle: (letter: string, page: string) => `${letter} is now the page ${page}`,
  autoBody: "Its result was clear, and the test's switch was on. Undo it on the page if you would rather keep what was there.",
  keptTitle: (letter: string, page: string) => `The test on ${page} ended: ${letter}, the page as it was, did best`,
  keptBody: "Its result was clear and the page was already what did best, so it stays as it is.",
  dropSure: "It ends before it starts: its variants' drafts are kept with it, and the page stays as it is.",
  undoSure: "The version the variant replaced is what visitors get again. The test stays ended, and its figures stay.",
  waitingAsks: { start: "Start the test", promote: (l: string) => `Make ${l} the page` },
} as const;

export const MENU_REFUSE = {
  noDomain: (id: string) => `No address has the id "${id}": list_page_domains names them, or leave domain_id out for your pages' own address.`,
  notPages: (host: string) => `${host} does not serve pages (it serves the blog or short links), so it has no menu.`,
  items: "Give the menu's items as a list: each { page_id, label } for a page of this address, or { href, label } for an https link.",
  tooMany: "A menu holds at most 12 items. Take some out.",
  item: (n: number) => `Item ${n} is not a page or a link: give { page_id, label } or { href, label }.`,
  labelLong: (n: number) => `Item ${n}'s label is too long: at most 60 characters.`,
  needsLabel: (n: number) => `Item ${n} is a link and needs a label: what a visitor reads.`,
  notHere: (n: number) => `Item ${n} names a page that is not on this address, or is archived. Choose one of this address's pages.`,
  twice: (n: number) => `Item ${n} names a page the menu has already.`,
  link: (n: number) => `Item ${n}'s link must be an https address.`,
  noteLong: "Keep the note under 500 characters.",
  reasonLong: "Keep the reason under 300 characters.",
  changed: "This menu changed since you looked at it. Look at it again.",
  nothingNew: "The draft is the same as the live menu: there is nothing to publish.",
  waitsAlready: "A tool's ask to publish this menu already waits for a person.",
  personOnly: "Only a person can publish a menu a tool asked to publish, or send it back.",
  noLongerWaiting: "This is no longer waiting: someone answered it.",
  sayWhy: "Say why, so whoever asked can put it right.",
} as const;

export const MENU_WORDS = {
  title: "Menu",
  about: "The menu a menu block draws on your pages at this address. Pages that are not live are left out of it, so it never leads to a missing page.",
  empty: { title: "No menu yet", hint: "Add your pages, and links elsewhere, in the order a visitor should see them. Then publish it, and put a menu block on your pages." },
  noPages: "No page is at this address yet: make one, then add it here. Links elsewhere can go in now.",
  states: { none: "Not published", live: "Live", changed: "Live with changes", waiting: waitingWords(true) },
  notLive: "Not live: left out of the menu until it is published",
  addPage: "Add a page",
  addLink: "Add a link",
  publish: "Publish the menu",
  takeOff: "Take the menu off",
  takeOffSure: "Every menu block at this address draws nothing until you publish the menu again. Its draft stays.",
  askTitle: (who: string, where: string) => `${who} asks to publish the menu on ${where}`,
  askBody: "It waits for you: publish it, or send it back with a reason.",
  releasedTitle: (who: string, where: string) => `${who} published the menu on ${where}, as you asked`,
  releasedBody: "It is live now.",
  sentBackTitle: (who: string, where: string) => `${who} sent back your menu for ${where}`,
  waitingAsks: "Publish the menu",
} as const;

export const MENU_BLOCK_WORDS = {
  about: "This block draws your address's published menu, with the page a visitor is on marked. Change the menu itself on the Menu screen.",
  open: "Open the Menu screen",
} as const;
