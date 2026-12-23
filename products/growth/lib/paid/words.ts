import { HEAD } from "@/lib/brand/head";
import type { AdsRule, AdsSource } from "@/lib/db/schema";

/** A person in an ad platform's list is always "people in an audience": in Growth a member is a person who signs in. */

export const RULE_WORDS: Readonly<Record<AdsRule, { label: string; line: string; sent: string }>> = {
  said_yes: { label: "Only people who said yes to ads", line: "A live yes, and not on Do not mail.", sent: "Only people who said yes to ads are sent." },
  customers_unless_no: { label: "Customers too, unless they said no", line: "People who said yes, and customers who were told and did not say no.", sent: "People who said yes to ads, and customers who have not said no, are sent." },
  unless_no: { label: "Everyone who has not said no", line: "Anyone not on Do not mail who has not said no.", sent: "Everyone who has not said no to ads, and is not on Do not mail, is sent." },
};

export const SOURCE_WORDS: Readonly<Record<AdsSource, string>> = {
  form: "on a form",
  preferences: "on the preferences page",
  member: "told a member of your team",
  fennec: "on your website, through Customers",
  tool: "recorded by an assistant",
  gpc: "their browser asked sites not to share their data",
  kept: "kept from before their details were erased, at their address",
};

export const NOT_ALLOWED_WORDS = {
  archived: "Archived",
  no_address: "No email address",
  do_not_mail: "On Do not mail: they asked not to hear from you, or their address no longer works.",
  said_no: "Said no to ads",
  not_asked: "Not asked yet",
  not_named: "Agreed before this platform was named in the question",
  region: "In the EEA, the UK or Switzerland, left out without a yes by your settings",
} as const;

/** Each off by default. */
export const ADS_SETTING_WORDS = {
  yesNamesOnly: {
    label: "A yes covers only the platforms its words named",
    description: "Off: a yes to ads covers every ad platform you connect. On: a person is sent only to the platforms the question named when they said yes.",
  },
  clickIdsYesOnly: {
    label: "Keep click ids only for people who said yes to ads",
    description: "Off: the click id a sign-up's page carried is kept for everyone who has not said no, and whose browser sends no Global Privacy Control while it is read as a no (a tick yes keeps them). On: only beside a yes.",
  },
  metaLimitedDataUse: {
    label: "Meta's Limited Data Use",
    description: "Off: Meta uses the people sent to it by its own terms. On: nobody is added to Meta lists through the key on Settings, Connections, which cannot carry Meta's Limited Data Use (as some US states' laws ask); removals still run.",
  },
  leaveOutEea: {
    label: "Leave out people in the EEA, the UK and Switzerland unless they said yes",
    description: "Off: under a wider rule they are sent like everyone else. On: a person whose country is in the EEA, the UK or Switzerland is sent only after a yes.",
  },
} as const;

export const CLICK_KEEP_WORDS = {
  everyone:
    "Everyone who has not said no to ads keeps one, unless their browser sends Global Privacy Control while it is read as a no and they do not tick yes: at once when the sign-up adds them, and for someone already in your contacts once they press the link in the email that names the sign-up. A later no takes theirs away.",
  yesOnly: "Only people who said yes to ads keep one, once their yes is proven by the link in the email that names the sign-up. A later no takes theirs away.",
} as const;

export const ASSISTANT_SENTENCE =
  "Starting an audience or a conversion, sending past events, letting held people in and widening who may be sent always wait for a person. An assistant may draft, pause, stop and record a no.";

export const ADS_COPY = {
  settingsLine: "Who may be sent to an ad platform, the question your forms ask, and when audiences sync.",
  ruleLine: "Only people the rule allows are ever sent, in an audience or as a conversion. A no (a browser's Global Privacy Control on a sign-up with no yes ticked counts as one while it is read as a no) and anything on Do not mail always win.",
  microsoftLine: "Microsoft takes only people who said yes, whatever the rule.",
  questionLine: "Every yes keeps the words it was given to.",
  preferencesAlways: "The preferences page always offers it.",
  syncLine: "Audiences sync once a day at this time, and at once after a release, a no or an erase.",
  recordYesLine: "A yes is the person's own. Say how they agreed: it is kept as the proof.",
  recordNoLine: "They are left out of every audience and conversion from now on.",
} as const;

export const ADS_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} can change this.`,
  noContact: "No contact has that id: list_contacts, or the People page, names them.",
  yesByTool: "A tool cannot agree for anyone: a person records a yes on the contact's page, saying how they agreed.",
  yesNeedsNote: "Say how they agreed, such as Told us on a call on 3 December: it is kept as the proof.",
  widenByTool: "Who may be sent is widened by a person, on Settings, Privacy.",
  clicksByTool: "Keeping click ids for more people is a person's choice, on Settings, Privacy.",
  lduByTool: "Turning off Meta's Limited Data Use is a person's choice, on Settings, Privacy.",
  ruleNoteLong: "Keep the note under 1,000 characters.",
  rule: "A rule is said_yes, customers_unless_no or unless_no.",
  onOff: "Give true or false.",
  questionLong: "Keep the question under 500 characters.",
  questionNamesNone: "The question names no ad platform. Name the ones you use: Google, Facebook, Instagram, LinkedIn or Bing.",
  syncAt: "Give the time as HH:MM, such as 05:00.",
  syncZone: "That is not a time zone. Give one such as Europe/London.",
  noteLong: "Keep the note under 500 characters.",
  noQuestionAsked: "No new words for the question wait: they were released, sent back, or replaced on Settings, Privacy.",
  questionChanged: "The words asked for changed after you looked: look at them again, then decide.",
  decideQuestion: `Only a person who can manage ${HEAD.name} releases new words for the question, or sends them back, on Settings, Privacy.`,
  sayWhy: "Say why you are sending them back: the person who asked reads it.",
} as const;

export const ACCOUNT_STATE_WORDS = {
  ready: "Ready",
  needs_terms: "Waiting for the terms",
  not_eligible: "Cannot use customer lists yet",
  exclusions_only: "Customer Match: exclusions and observation only",
  broken: "Needs reconnecting",
  removed: "Disconnected",
  unreadable: "Cannot be read",
  expiring: (days: number) => (days <= 1 ? "Expires tomorrow" : `Expires in ${days} days`),
} as const;

export const NOT_YET = {
  zernio: (platform: string) => `${platform} is reached through Zernio, and its key is not set yet. A person who can manage ${HEAD.name} sets it on Settings, Connections.`,
  practiceOff: "The practice platform is drawn only on a server with a practice folder (the preview and the tests).",
} as const;

export const ZERNIO_COPY = {
  line: "Google Ads, Meta, LinkedIn and Microsoft Advertising are reached through Zernio's Ads API: one key, and no platform approval of your own.",
  link: "Link the ad accounts the company already has at Zernio, on its own connect pages. Then make an API key there and paste it here.",
  own: "The ad accounts and their spend are the company's own. Each platform's advertising terms are accepted there and in its own ad manager (Meta's Custom Audience terms, Microsoft's Customer Match terms, Google's Customer Match policy). The lawful basis for every list and event is the company's too.",
  meter: "Zernio bills ads at 0.01 USD per active ad a month after the first 500, and an ads connection counts as one connected account there, however many ad accounts it reaches. Audiences and conversions carry no charge of their own.",
  fromSocial: "Uses the posting service's key, copied here: changing one never changes the other.",
  socialOffer: "Your posts already go through Zernio.",
} as const;

export const ZERNIO_REFUSE = {
  manage: `Only a person who can manage ${HEAD.name} sets the Zernio key, on Settings, Connections.`,
  key: "Paste the API key Zernio made for the company: one word, kept sealed and never shown again.",
  noSocialKey: "Your posts do not go through Zernio. Paste Zernio's key here instead.",
  notSet: "The Zernio key is not set yet.",
} as const;

export const ACCOUNT_REFUSE = {
  connect: `Only a person who can manage ${HEAD.name} connects an ad account.`,
  manage: `Only a person who can manage ${HEAD.name} changes an ad account.`,
  notFound: "No ad account has that id: list_ad_accounts names them.",
  signInLost: "That sign-in was already used, ended, or was started by someone else. Start again from Ad accounts.",
  chooseOne: "Tick at least one account to connect.",
  removed: "That ad account was disconnected. Connect it again from Ad accounts.",
  notBuilt: "This server cannot reach that platform yet.",
  uses: "Uses are audiences, conversions and spend.",
  termsTick: "Only Google and Microsoft ask the company to say it accepted their customer-list terms.",
} as const;

export const BROKEN_WORDS: Readonly<Record<string, (platform: string) => string>> = {
  auth_revoked: (p) => `${p} ended this connection. Reconnect the account, and its audiences catch up.`,
  unreadable: () => "Its sign-in can no longer be opened on this server (the server's secret changed). Reconnect it.",
  forbidden: (p) => `${p} refused this connection. Reconnect it as a person who can manage the account there.`,
};

export const AUDIENCE_REFUSE = {
  notFound: "No audience has that id: list_ad_audiences names them.",
  removed: "That audience was removed from the platforms. Make a new one.",
  segment: "Choose a segment: who the audience follows. list_segments names them.",
  noSegment: "No segment has that id: list_segments names them.",
  segmentArchived: (name: string) => `${name} is archived: choose a live segment.`,
  kind: "kind is people (hashed addresses) or companies (LinkedIn only).",
  name: "Keep the name under 120 characters.",
  accounts: "account_ids is a list of ad accounts, from list_ad_accounts.",
  noAccount: "One of those ad accounts is not used for audiences, or does not exist: list_ad_accounts names them.",
  companiesLinkedIn: "A company audience goes to LinkedIn only: the companies these people work at, by name and email domain.",
  sendNames: "send_names is true or false.",
} as const;

export const START_REFUSE = {
  waiting: "It already waits for a person.",
  removed: "It was removed from the platforms. Make a new audience.",
  notDraft: "Only a draft starts. A live audience whose segment changed releases its new rules; a paused one resumes.",
  inStep: "It already sends what its rules say: nothing new to release.",
  noDestination: "Choose at least one ad account it goes to.",
  nobody: (segment: string) => `Nobody in ${segment} may be sent to these platforms under your rules on Settings, Privacy: the story says who is left out, and why.`,
  segmentArchived: (segment: string) => `${segment} is archived: choose a live segment.`,
  decide: `Only a person who can manage ${HEAD.name} releases an audience, or sends it back, on its page.`,
  noAsk: "Nothing waits for a person on it.",
  reason: "Say why it goes back: the person who asked reads it.",
  notLive: "Only a live audience pauses.",
  notPaused: "Only a paused audience resumes.",
  notGuarded: "Only an audience the ten-times guard paused has a new size to accept.",
  pausedWithdrew: "It was paused, so the ask to release its new rules was withdrawn. Ask again once it is resumed.",
  letIn: `Only a person who can manage ${HEAD.name} lets held people in, on the audience's page.`,
  noneHeld: "Nobody is held on it now.",
  heldChanged: "The people held changed since you looked: look again before you let them in.",
} as const;

export const ASK_WAITS = `It waits for a person: a person who can manage ${HEAD.name} releases it on its page, or sends it back with a reason.`;

export const ASKS_FOR: Readonly<Record<"start" | "new_rules" | "resume", string>> = { start: "Start syncing", new_rules: "Release the new rules", resume: "Resume syncing" };

export function failureWords(kind: string, platform: string, detail: string | null, retryAt: string | null): string {
  switch (kind) {
    case "auth_revoked":
      return `${platform} ended this connection. Reconnect the account, and the audience catches up.`;
    case "forbidden":
      return `${platform} refused this connection. Reconnect it as a person who can manage the account there.`;
    case "terms":
      return `Accept ${platform}'s customer list terms for this ad account in ${platform}, then press Check.`;
    case "not_eligible":
      return `${platform} does not let this account use customer lists yet${detail ? `: ${detail}` : "."}`;
    case "rate_limited":
      return `${platform} asked to slow down. It tries again${retryAt ? ` at ${retryAt}` : " soon"}.`;
    case "transient":
      return `${platform} did not answer. It tries again${retryAt ? ` at ${retryAt}` : " soon"}.`;
    case "gone":
      return `This list was deleted in ${platform}. It is made anew at the next sync.`;
    case "disconnected":
      return `Disconnected: this app can no longer change this list. Remove it in ${platform}, or reconnect and remove it here.`;
    default:
      return `${platform} refused the list${detail ? `: ${detail.slice(0, 200)}` : "."}`;
  }
}

export const CONVERSION_ASKS_FOR: Readonly<Record<"start" | "release_changes" | "resume" | "past_events", string>> = {
  start: "Start sending",
  release_changes: "Release the new rules",
  resume: "Resume sending",
  past_events: "Send past events",
};

export const CONVERSION_REFUSE = {
  notFound: "No conversion has that id: list_ad_conversions names them.",
  name: "Give it a name, under 120 characters.",
  source: "source is signup (confirmed sign-ups on your forms) or deal_won (deals won in Fennec).",
  leadsWait: "New leads in Fennec are not a choice yet: count sign-ups or won deals.",
  forms: "forms is a list of form ids, from list_forms.",
  noForm: "One of those forms does not exist: list_forms names them.",
  valueRule: "value is none, fixed or deal.",
  dealValue: "Only a won deal has a deal's value.",
  fixedValue: "Give the fixed value as an amount, such as 49.90, and a three-letter currency, such as GBP.",
  destinations: "destinations is a list of { account_id, target_id }, from list_ad_accounts and list_ad_conversion_targets.",
  noAccount: "One of those ad accounts is not used for conversions, or does not exist: list_ad_accounts names them.",
  target: (platform: string) => `Choose where at ${platform} it is counted: list_ad_conversion_targets names the places.`,
  metaEvent: "Name Meta's event, such as Lead, CompleteRegistration or Purchase.",
  sourceLive: "A started conversion keeps its source: make a new one to count something else.",
  waiting: "It already waits for a person.",
  notDraft: "Only a draft starts. A live conversion whose rules changed releases them; a paused one resumes.",
  inStep: "It already sends what its rules say: nothing new to release.",
  noDestination: "Choose at least one ad account it is told to.",
  notLive: "Only a live conversion pauses.",
  notPaused: "Only a paused conversion resumes.",
  pastNotLive: "Past events are sent by a started conversion.",
  noPast: "No past event is waiting that a platform still takes.",
  decide: `Only a person who can manage ${HEAD.name} releases a conversion, or sends it back, on its page.`,
  noAsk: "Nothing waits for a person on it.",
  reason: "Say why it goes back: the person who asked reads it.",
  pausedWithdrew: "It was paused, so the ask was withdrawn. Ask again once it is resumed.",
  sendAgain: "Only a send that failed or was refused is sent again, for a live conversion.",
  rule: "Only LinkedIn's rules are made here: choose a LinkedIn ad account.",
  makeRule: `Only a person who can manage ${HEAD.name} makes a conversion rule in an ad account.`,
  ruleType: "type is one of LinkedIn's: SIGN_UP, LEAD, QUALIFIED_LEAD, PURCHASE.",
  targetsFailed: (platform: string, detail: string) => `${platform} did not list its places: ${detail}`,
} as const;

export const SPEND_REFUSE = {
  notFound: "No ad account has that id: list_ad_accounts names them.",
  notUsed: "That ad account is not used for spend: set_ad_account_uses turns it on.",
  reconnect: "That ad account needs reconnecting before its spend can be read.",
  range: "Give from and to as days, YYYY-MM-DD, from no later than to, at most 731 days apart.",
  by: "by is account, campaign, day or tag.",
} as const;

export const SPEND_IN_RESULTS = {
  placed: (platform: string, channel: string) => `${platform}'s spend counts in Results under ${channel}, where its ad traffic lands by your channel rules.`,
  unplaced: (platform: string, channel: string) => `${HEAD.name} cannot place ${platform}'s ad traffic in a channel by your rules, so its spend counts in Results under ${channel}.`,
} as const;

export function notSentWords(reason: string, platform: string, company: string, days: number, detail: string | null): string {
  switch (reason) {
    case "no_permission":
      return "Not sent: your rule on Settings, Privacy leaves them out.";
    case "not_named":
      return `Not sent: their yes did not name ${company}.`;
    case "no_click":
      return `Not sent: no ${company} click id. ${platform} takes these events only with its own click id.`;
    case "no_match":
      return `Not sent: no ${company} click id, and no address ${platform} can match.`;
    case "too_old":
      return `Not sent: too old for ${platform}, which takes events up to ${days} days old.`;
    case "before_start":
      return "Not sent: it happened before this conversion started. Send past events sends it.";
    case "destination_off":
      return "Not sent: this ad account was taken away from the conversion.";
    case "no_corrections":
      return `${platform} takes no corrections: the first figure stands.`;
    case "taken_back":
      return "Not sent: it was taken back before it went.";
    case "not_allowed_now":
      return "Not restated: they no longer allow it, so only a taking back would go.";
    case "erased":
      return "Not sent: the person was erased.";
    default:
      return detail ?? "Not sent.";
  }
}

export const guardWords = (audience: string, segment: string, would: number, released: number): string =>
  `${segment} would now send ${would.toLocaleString("en-GB")} people, ten times the ${released.toLocaleString("en-GB")} released in ${audience}. Nothing was added, and it is paused. Look at the segment: if it is right, accept the new size on its page, then resume it.`;

export const SYNC_REFUSE = {
  notLive: "Only a live audience syncs: start it, or resume it, first.",
  tooSoon: (at: string) => `It synced at ${at}: Sync now is offered again ten minutes after.`,
  remove: `Only a person who can manage ${HEAD.name} removes an audience from the platforms.`,
  noDestination: "That ad account is not one of this audience's destinations.",
} as const;
