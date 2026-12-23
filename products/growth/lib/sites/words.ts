import { HEAD } from "@/lib/brand/head";

export const SITE_LIMITS = {
  name: 80,
  origins: 5,
  pieces: 20,
  privacy: 500,
} as const;

export const SITE_REFUSE = {
  notFound: "No site has that id: list_sites, or the On your site page, names them.",
  name: "Name the site.",
  manageAdd: `Only a person who can manage ${HEAD.name} adds a site.`,
  manageWhere: `Only a person who can manage ${HEAD.name} changes where a site answers, or its privacy notice.`,
  /** A tool may turn the switch on at once, never off while the hold is on. */
  noticeOffByTool: 'While the hold is on, a tool cannot turn off "Refuse to show forms and guides without a privacy notice": a person turns it off On your site.',
  manageTurnOn: `Only a person who can manage ${HEAD.name} turns a site on.`,
  noOrigins: "Give the site's address, such as https://www.example.com.",
  origin: "Give the site's address only, such as https://www.example.com.",
  appOrigin: (origin: string) => `${origin} is where ${HEAD.name} or another Foxden app runs. Give your own website.`,
  tooManyOrigins: `A site has at most ${SITE_LIMITS.origins} addresses.`,
  originTaken: (origin: string, site: string) => `${origin} is already an address of ${site}: a website is one site, with one line to paste.`,
  privacy: "Give the privacy notice as a page's full address, starting https://.",
  privacyFirst: "This site refuses to show forms and guides without your privacy notice: set its address under Addresses and privacy, or turn the site's switch off.",
  notPiece: (name: string) => `${name} is not one of your live forms or guides.`,
  pieceId: "No sign-up form or guide has that id: list_forms and list_guides name them.",
  tooManyPieces: `A site shows at most ${SITE_LIMITS.pieces} forms and guides.`,
  archived: "This site is archived. Bring it back first.",
  notArchived: "This site is not archived.",
  waitsAlready: "A change to this site already waits for a person: it is released or sent back on the site's page first.",
  askedAlready: "This site already waits for a person to turn it on.",
  onAlready: "This site is already on.",
  offAlready: "This site is already switched off.",
} as const;

export const POPUP_LIMITS = {
  heading: 80,
  line: 240,
  seconds: [5, 120],
  percent: [20, 90],
  paths: 20,
  path: 200,
  days: [1, 90],
} as const;

export const SITE_POPUP_REFUSE = {
  shape: "Give the pop-up as an object: form_id or guide_id, heading, line, image, opens, seconds, percent, where, paths, devices, remember, days.",
  onePiece: "A pop-up offers one thing: a sign-up form or a guide, not both.",
  choosePiece: "Choose what the pop-up offers first.",
  pieceNotShown: "The pop-up offers a form or guide this site does not show: add it under What it shows, or choose another.",
  pieceGone: "The pop-up offers one you took off: choose something else for the pop-up, or turn the pop-up off, first.",
  needsHeading: "Give the pop-up a heading first.",
  heading: `Keep the pop-up's heading under ${POPUP_LIMITS.heading} characters.`,
  line: `Keep the pop-up's line under ${POPUP_LIMITS.line} characters.`,
  image: "Choose the picture from your image library (list_images or upload_image).",
  opens: "Say when it opens: delay (after some seconds), scroll (after some of the page), exit (when the pointer leaves a wide window) or button (only from a button).",
  seconds: `Open it after ${POPUP_LIMITS.seconds[0]} to ${POPUP_LIMITS.seconds[1]} seconds: never in the first ${POPUP_LIMITS.seconds[0]}.`,
  percent: `Open it after ${POPUP_LIMITS.percent[0]} to ${POPUP_LIMITS.percent[1]} per cent of the page.`,
  where: "Say where it opens: all (every page), only (pages starting with these paths) or except (every page but these).",
  path: "Give each path as an address on your site starts, such as /blog.",
  noPaths: "Name at least one path, such as /blog, for the pages it opens on.",
  tooManyPaths: `A pop-up names at most ${POPUP_LIMITS.paths} paths.`,
  devices: "Say where it opens: all (every screen) or wide (wide screens only).",
  remember: "Say how long it is remembered: visit (for the visit) or days (for some days).",
  rememberAfterYes: "Say whether its days wait for your consent banner's yes: true or false.",
  days: `Remember it for ${POPUP_LIMITS.days[0]} to ${POPUP_LIMITS.days[1]} days.`,
  changed: "The pop-up, or what the site shows, changed after you looked: look at it again, then turn it on.",
} as const;

export const SITE_POPUP_COPY = {
  visit:
    "The browser keeps one note for this site in the tab's session storage, that the visitor closed or answered the pop-up, and deletes it when the tab closes. No cookie, nothing that tells visitors apart.",
  days:
    "The browser keeps one date for this site, and the pop-up stays away for the days you choose. When your consent banner calls SiteSignup.allowRemembering(false), the date is deleted. No cookie, nothing that tells visitors apart.",
  afterYes:
    "Remember a closed pop-up only after the consent banner's yes: for the visit until your banner calls SiteSignup.allowRemembering(true), then for its days.",
  call: '(function(S){S.allowRemembering?S.allowRemembering(true):(S.q=S.q||[]).push(["allowRemembering",true])})(window.SiteSignup=window.SiteSignup||{})',
  callNo: '(function(S){S.allowRemembering?S.allowRemembering(false):(S.q=S.q||[]).push(["allowRemembering",false])})(window.SiteSignup=window.SiteSignup||{})',
  /** A no given before the script loads is kept. */
  callWhen: "Run it on every page where your banner has the visitor's answer, as soon as it does: it works before this script has loaded, and after.",
  results: "Shown counts each time the pop-up opened. We do not tell visitors apart; the script keeps one date that a visitor closed or answered the pop-up, and nothing else.",
  resultsTracked: "Shown counts each time the pop-up opened, without telling visitors apart; for it the script keeps one date that a visitor closed or answered the pop-up. Site tracking, through the same line, keeps what its own page says.",
  notLegal: "This is information, not legal advice.",
  trackedToo: "The same line counts visits on this site for Site tracking, which writes the words about visits and their cookies:",
} as const;

export const SITE_CHANGE_REFUSE = {
  changed: "The site, or the change asked for, moved after you looked: look at it again, then decide.",
  noLongerWaiting: "That change no longer waits: it was released, sent back, or the site was archived.",
  personOnly: "Only a person releases a change to a site, or sends it back, on the site's page.",
  manageWhere: `Only a person who can manage ${HEAD.name} releases a change to where a site answers, or its privacy notice.`,
  sayWhy: "Say why you are sending it back: the asker reads it.",
} as const;

export const SITE_WALL_REFUSE = {
  shape: "Give the walls as a list, each with a name, a heading, its testimonial ids and a layout.",
  tooMany: "A site has at most 5 testimonial walls. Take one out first.",
  noKey: (key: string) => `${key} is not a wall's key: keep the key get_site names, or leave it out for a new wall.`,
  twice: "The same wall is given twice. Give each wall once.",
  name: "Give the wall a name, so the team knows which it is.",
  nameLong: "Keep a wall's name under 80 characters.",
  headingLong: (name: string) => `Keep the heading of ${name} under 120 characters.`,
  badId: (name: string) => `${name} names a testimonial ${HEAD.name} cannot read: choose one from your agreed testimonials.`,
  repeat: (name: string) => `${name} names one testimonial twice. Take out the repeat.`,
  tooManyTestimonials: (name: string) => `${name} names more than 12 testimonials. Take some out.`,
  layout: "A wall's layout is grid or list.",
  noTestimonial: (id: string) => `No testimonial has the id ${id}: list_testimonials names them.`,
} as const;

export const SITE_ASK_COPY = {
  waits: "The site is added, switched off: your website shows nothing from it until a person turns it on, on its page.",
  turnOnWaits: "Your ask to turn the site on waits for a person, on its page.",
  asks: "Show forms and guides on the website",
} as const;

export const SITE_COPY = {
  privacyHint: (tracking: string | null) =>
    `This site's privacy notice, shown under every form and guide on your website. Site tracking keeps its own, linked from its card${tracking ? ` (now ${tracking})` : ", not set yet"}; while either is empty, the other is used.`,
  keeps:
    "The script sets no cookie. It asks for what this site shows, draws it, and counts each piece it draws: nothing about the visitor, the page they read or where they came from. Only the pop-up keeps a note in the browser, as Remembering says.",
  keepsTracked:
    "For forms and guides the script asks for what this site shows, draws it, and counts each piece it draws: nothing about the visitor. Only the pop-up keeps a note in the browser, as Remembering says. Site tracking counts visits on this site through the same line, and sets the cookies its own words for your privacy notice name.",
  results: "Drawn counts each time a piece was drawn on a page of your site. We do not tell visitors apart, and the script sends nothing about who they are.",
  resultsTracked: "Drawn counts each time a piece was drawn on a page of your site, without telling visitors apart. Site tracking counts visits through the same line, and a remembered visitor's sign-up carries their browser's number, as its own page says.",
  notSeen: "Not seen yet",
} as const;

export const SITE_COUNTING = {
  add: "Count its visits",
  addLine: "Which pages are opened and where visits come from. Nothing is stored on the visitor's device, and nothing about any visitor is kept.",
  none: "Visits to this website are not counted.",
  missing: (hosts: readonly string[]) => `Not counted on ${hosts.join(", ")}.`,
  addMissing: "Count there too",
} as const;

/** Advice, not a gate. */
export const SITE_PRIVACY_ADVICE = "Add your privacy notice under Addresses and privacy: your forms and guides link to it.";

export const SITE_NEEDS_PRIVACY_COPY = {
  label: "Refuse to show forms and guides without a privacy notice",
  on: "This site shows its forms and guides only while your privacy notice's address is set.",
  off: "This site shows its forms and guides before your privacy notice's address is set; they then have no link to it.",
} as const;
