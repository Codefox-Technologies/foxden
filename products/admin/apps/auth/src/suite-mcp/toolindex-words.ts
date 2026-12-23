import { productName } from "./names";

/**
 * Data only. A search that misses is mended here when the suite names the thing otherwise, else in the tool's
 * own description; never to steer one query.
 */

/**
 * Words a person uses for each product that its tools' own text may not, one row per prefix in
 * `SUITE_PRODUCTS`.
 */
export const PRODUCT_WORDS: Readonly<Record<string, string>> = {
  arctic: "meetings meeting notes recording transcript calendar notetaker bot attendees action items",
  fennec: "crm sales leads deals contacts companies pipeline stages quotes tasks forecast reports",
  corsac: "signatures sign signing esign documents envelopes templates recipients",
  pampas: "forms surveys questionnaires responses respondents submissions",
  library: "docs documents pages wiki knowledge files notes spaces rooms",
  sechura: "work boards records assignments approvals automations dependencies",
  cape: "calls phone dialer telephony callbacks worklist voicemail",
  pulse: "delivery projects work items tickets issues bugs workstreams sprints plans roadmap",
  admin: "people users organisations organizations grants access keys invitations audit",
  culpeo: "support conversations inbox chat messages slack whatsapp customers helpdesk",
  growth: [
    "marketing email campaigns newsletters audience subscribers mailing unsubscribes",
    "journeys automations automated emails drip sequence welcome series onboarding nurture autoresponder win-back re-engagement anniversary birthday workflow",
    "landing pages web pages publish short links visits",
    "social posts bluesky mastodon linkedin facebook instagram publish schedule calendar accounts",
    // Not "surveys" or "nps": Growth's survey tools say them in their own words, and a word here lifts every one
    // of its tools over Pampas's forms.
    "feedback reviews testimonials",
    "inbox mentions comments replies listening brand monitoring share of voice sentiment",
    "ads ad audiences said yes to ads",
    "public archive",
    "outreach cold prospecting",
    "custom report builder csv",
  ].join(" "),
};

export const APP_NAMES: Readonly<Record<string, string>> = {
  fennec: "crm",
  library: "vulpes",
  admin: "console",
  growth: `marketing ${productName("growth")}`,
};

/** They make a query a question about what is there, not a change. Read before stopwords go. */
export const ASKING = new Set("who what which where when how whose show find search see view display read count".split(" "));
/** For a tool whose product states no `readOnlyHint`. */
export const WRITE_VERBS = new Set(
  (
    "accept acknowledge add advance apply archive assign attach backfill book cancel capture claim classify comment complete confirm " +
    "control convert create decline define delete detect disconnect discard dismiss disqualify dispatch draft duplicate edit email end " +
    "enhance enrich finish force generate grant hang hold import invite label leave link log map mark merge move open order patch pin " +
    "place plan prepare presign propose provision publish push qualify raise reassign recompute record refresh reinstate reissue release " +
    "relink remind remove rename reopen repair replay request require resend reset resolve restore retry return revert revoke run save " +
    "schedule send set skip start stop suspend tag take test transfer triage unarchive unlink unpublish update upload verify void watch " +
    "withdraw wrap"
  ).split(" "),
);

export const STOPWORDS = new Set(
  (
    "a an and any are as at be by can do for from has have how i in into is it its me my of on one or our that the their them this to up use using was what when where which who with you your " +
    "about again all also am been but could did does don doesn hasn haven he her here him his isn just let ll might must need not now please re right s she should so some someone somebody still t than then " +
    "there these they those us ve via want wants we were whose why will would yet"
  ).split(" "),
);

/**
 * To British spelling on both sides before stemming. `-ize`/`-yze` are a rule in `spelling`; these are the
 * rest.
 */
export const SPELLINGS: ReadonlyArray<readonly [string, string]> = [
  ["color", "colour"],
  ["favor", "favour"],
  ["favorite", "favourite"],
  ["behavior", "behaviour"],
  ["honor", "honour"],
  ["labor", "labour"],
  ["catalog", "catalogue"],
  ["center", "centre"],
  ["gray", "grey"],
  ["enroll", "enrol"],
  ["fulfill", "fulfil"],
  ["dialing", "dialling"],
  ["dialed", "dialled"],
  ["dialer", "dialler"],
  ["canceled", "cancelled"],
  ["canceling", "cancelling"],
  ["labeled", "labelled"],
  ["labeling", "labelling"],
  ["modeling", "modelling"],
  ["traveling", "travelling"],
  ["signaling", "signalling"],
];

/**
 * Matched at `SYNONYM_WEIGHT`, so a tool's own word still wins. One group per line; a word may sit in more
 * than one.
 */
export const SYNONYM_GROUPS: readonly string[] = [
  "cancel void revoke withdraw stop abort",
  "delete remove destroy erase trash",
  "archive hide",
  "update edit change modify set rename",
  "create add new make",
  "get fetch show view read detail",
  "search find lookup look query",
  "send email mail message notify reply",
  "remind reminder nudge chase",
  "person people user member staff employee colleague teammate",
  "contact person lead",
  "company account organisation organization org client customer",
  "ticket issue bug work item task",
  "document doc file pdf attachment",
  "page note wiki article",
  "signature sign esign signer envelope",
  "meeting recording",
  "transcript transcription",
  "form survey questionnaire",
  "reply respond answer message",
  "bug problem raise report",
  "report stats statistic metric analytics kpi summary dashboard",
  "assign owner reassign",
  "schedule book",
  "move advance progress",
  "won win close closed",
  "price pricing cost quote",
  "export download",
  "import upload",
];

/**
 * Each word on the left also searches for the words on the right, never the other way, so "ticket" finds a
 * work item while "item" does not drag in every ticket. `=deal` is the same thing under another name and
 * counts in full; a plain word is only related and counts at `SYNONYM_WEIGHT`, unless the person's own word is
 * in no tool at all.
 */
export const SUITE_SYNONYMS: Readonly<Record<string, string>> = {
  // Records
  opportunity: "=deal",
  quotation: "=quote",
  firm: "company",
  account: "company user",
  customer: "contact visitor",
  rep: "owner user",
  // A campaign's prospect is a record of its own; a person calling a lead a prospect still finds the lead.
  prospect: "lead contact",
  // Signing (Corsac)
  agreement: "document sign",
  contract: "document sign paper",
  nda: "document sign",
  envelope: "=document",
  paperwork: "document paper",
  signer: "=recipient sign",
  esign: "=sign",
  box: "field",
  // Forms (Pampas)
  survey: "=form",
  questionnaire: "=form",
  submission: "=response",
  // An enquiry arrives as a form's response and is worked as a lead.
  enquiry: "=response =lead",
  answer: "response",
  feedback: "response",
  fill: "response",
  // Docs (Library)
  wiki: "page library search",
  doc: "page",
  docs: "page",
  playbook: "page",
  handbook: "page",
  article: "knowledge page",
  paragraph: "part",
  faq: "knowledge",
  // Delivery (Pulse)
  ticket: "=work item",
  broken: "bug raise",
  engagement: "=workstream",
  project: "workstream",
  attach: "attachment upload",
  // Support (Culpeo)
  chat: "conversation",
  reply: "message send",
  helpdesk: "inbox conversation",
  support: "conversation inbox",
  bot: "agent notetaker",
  // Calls and meetings (Cape, Arctic)
  phone: "call",
  // A call ringing on a Cape console is an offer.
  ring: "call offer",
  rang: "call rung",
  rung: "call",
  dial: "call",
  recorder: "notetaker",
  standup: "meeting",
  video: "recording",
  // Work and reporting
  new: "newest",
  latest: "=newest",
  follow: "task",
  done: "complete",
  tick: "done complete",
  finish: "complete",
  deadline: "expire expiry",
  happen: "timeline activity",
  recently: "timeline activity",
  long: "time days",
  quickly: "fast",
  respond: "answer responsiveness",
  agree: "decision decide",
  belong: "own owner",
  automatic: "automation",
  automatically: "automation",
  pay: "payout payment",
  commission: "payout",
  referral: "partner",
  slip: "risk",
  spreadsheet: "csv import",
  excel: "csv",
  // People and access
  administrator: "admin role",
  promote: "role",
  leaver: "suspend",
  offboard: "suspend revoke",
  access: "grant",
  assign: "assignee owner",
  free: "available",
  overloaded: "load allocation",
  busy: "load",
  off: "disable",
  // Setup
  configure: "setup",
  webhook: "event subscription destination",
  notify: "event notification",
  // Verbs
  back: "restore unarchive reopen",
  undo: "restore revert",
  twice: "duplicate",
  failed: "retry dead",
  typo: "update correct",
  fix: "update correct",
  show: "list get",
  display: "list",
  view: "list get",
  build: "create",
  raise: "create",
};

/** Phrases whose words mean nothing alone (most are stopwords), read off the query before it is split. */
export const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bwho am i\b/g, "whoami"],
  [/\bwho (?:did|changed|edited|deleted|removed)\b/g, "audit"],
  [/\btake away\b/g, "revoke"],
  // What "came in" is the newest of what a list holds.
  [/\b(?:came|come|comes|coming) in\b/g, "newest"],
  [/\bstand[- ]ups?\b/g, "standup"],
];
