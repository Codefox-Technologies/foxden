import { z } from "zod/v4";
import { boundedArray } from "../validation/bounded-array-v4.ts";
import { codeShapedId } from "./events.ts";

/**
 * Growth and Fennec: the marketing app mails the people in the CRM, and an unsubscribe in either stops both.
 *
 * Asked by Growth's server (its worker), never a browser:
 *
 * - **Contacts changed since a cursor** (`contact.changed`): a page at a time, in `(updated_at, id)` order, up to a
 *   horizon Fennec computes so that a contact changed while a page is read is on a later page, never skipped. Or, with
 *   `ids`, which of those contacts Fennec still has (a cursor never reports a deletion). Growth keeps a mirror of them.
 * - **Unsubscribe** (`contact.refuse_email`): sets Fennec's `email_unsubscribed_at` for a contact (by Fennec's id, or
 *   an address) when it is not set already. It can only set the flag, never clear it.
 * - **Allow email again** (`contact.allow_email`): an unsubscribe Growth asked for was taken back there. Fennec clears
 *   its flag only when Growth's own ask set it and nothing newer did: the person's use of Fennec's own unsubscribe link,
 *   or a later ask of Growth's, keeps it.
 * - **The timeline** (`timeline.tell`): a batch of "sent", "clicked" and "answered" events, written on each
 *   person's timeline in Fennec as `email_event` entries (never `email_sent`, which Fennec counts as a sales touch), once
 *   per campaign, contact and kind however often a batch is delivered. An answer to a survey carries the answer; a low
 *   one is `raise`d, and Fennec also makes a task to follow it up (`growthFollowUpTask`), once per answer. "visited" (a
 *   known person's visits to the company's website on one UTC day) and "signed_up" (a sign-up on a Growth form) are
 *   written as `system` entries on the contact alone, once per contact and day and once per sign-up; they are sent only
 *   to a Fennec whose contacts answer lists them in `timelineKinds` (an older one refuses a batch with an unknown kind).
 *   A guide's first download ("downloaded") is a `system` entry, once per request, and comes in batches of its own, so a
 *   Fennec that does not know the kind yet refuses only those and never holds back a campaign's events.
 * - **Deals changed since a cursor** (`deal.changed`): every deal, open, won and lost, a page at a time in
 *   `(updated_at, id)` order up to a horizon, as the contacts door reads; or, with `ids`, which of them Fennec still has.
 *   Growth credits each won deal to the touches of its people, and shows revenue to the people its own setting allows.
 *   Each deal may say its pipeline, stage and when it entered it, and the page its pipelines, stages and lead stages
 *   (Growth's journeys and segments read them); a Fennec that predates them sends none.
 * - **Companies changed since a cursor** (`company.changed`): what groups people into an account (name, website
 *   host, vertical, size, location, a test flag), as the contacts door reads; each contact names its `companyId`.
 * - **A marketing score** (`score`): Growth's lead score for a person, kept by Fennec as a field (newest `at` wins,
 *   `score: null` clears it), sent only to a Fennec whose contacts answer lists `score` in `timelineKinds`.
 * - **A task on the timeline** (`task`): a journey's step asks Fennec for a task on a person, made once per `taskRef`
 *   however often it is delivered (`growthJourneyTask` words it for both ends); sent only to a Fennec whose contacts
 *   answer lists `task` in `timelineKinds`.
 *
 * - **A lead from a mention** (`lead.from_mention`): a person in Growth's inbox chose to make what someone wrote in public
 *   (a question about a price, a demo, help) an inbound lead in Fennec, owned by them. The same mention asked again
 *   answers the same lead. Only by a person's press, never by a rule.
 * - **A note on a contact** (`contact.note`): what someone wrote, as a note on a person Fennec holds (one Growth
 *   mirrors), once per mention and contact.
 *
 * One secret per pair, `GROWTH_FENNEC_SECRET`, through the suite door (`../suite/door.ts`);
 * off until both ends hold it. Golden examples both products test against: `./fixtures/growth-fennec.json`.
 */

/** A page holds at most this many contacts, whatever `limit` asked; without one, the default. */
export const GROWTH_CONTACTS_MAX_PAGE = 500;
export const GROWTH_CONTACTS_DEFAULT_PAGE = 200;
/** How many ids one existence check may name. */
export const GROWTH_CONTACTS_MAX_IDS = 500;
/** How many events one timeline delivery carries. */
export const GROWTH_TIMELINE_MAX_EVENTS = 200;
/** A deals page holds at most this many deals, whatever `limit` asked; without one, the default. */
export const GROWTH_DEALS_MAX_PAGE = 500;
export const GROWTH_DEALS_DEFAULT_PAGE = 200;
/** How many ids one deals existence check may name. */
export const GROWTH_DEALS_MAX_IDS = 500;

const id = codeShapedId(120);
const instant = z.string().datetime();
const email = z.string().trim().toLowerCase().email().max(320);
/** A link back to the other product. Only ever http(s): it is drawn as a link. */
const webUrl = z.string().max(2000).url().refine((v) => /^https?:\/\//i.test(v), "http_url_expected");
/** Fennec's position in its contacts: opaque to Growth, which keeps it and sends it back. */
const cursor = z.string().min(1).max(300);

export const growthContactsRequestSchema = z.object({
  /** Where the last page ended (its `next`); null or absent: from the beginning. */
  cursor: cursor.nullable().optional(),
  /** How many to answer at most. Fennec caps it at `GROWTH_CONTACTS_MAX_PAGE`. */
  limit: z.number().int().min(1).max(100_000).optional(),
  /** Instead of a page: which of these contacts Fennec still has. The cursor is then ignored. */
  ids: boundedArray(id, GROWTH_CONTACTS_MAX_IDS, 1).optional(),
});

export type GrowthContactsRequest = z.infer<typeof growthContactsRequestSchema>;

export const growthContactSchema = z.object({
  /** Fennec's contact id: the key Growth mirrors by. */
  id,
  /** As Fennec keeps it. A contact with no address is never sent. */
  email: z.string().min(3).max(320),
  firstName: z.string().max(200).nullable(),
  lastName: z.string().max(200).nullable(),
  /** The company's name, when the contact has one. */
  company: z.string().max(300).nullable(),
  jobTitle: z.string().max(300).nullable(),
  /** Fennec's lead source key, when it has one. */
  leadSource: z.string().max(200).nullable(),
  /** The stage key (`leadStages`) of their newest lead, or null with none; absent from a Fennec that predates it. */
  leadStage: z.string().min(1).max(120).nullable().optional(),
  /** Fennec's id of their company (the companies door), or null with none; absent from a Fennec that predates it. */
  companyId: id.nullable().optional(),
  /** Set when the person unsubscribed from email in Fennec (or Growth wrote it there). */
  unsubscribedAt: instant.nullable(),
  archivedAt: instant.nullable(),
  updatedAt: instant,
  /** The person in Fennec, where their name, address and company are changed. The caller checks the origin. */
  url: webUrl,
  /**
   * Optional (an older Fennec sends neither, which means a person's, as before): the contact was made through Fennec's
   * MCP rail (an assistant's write), and when that rail made it or last changed its address or a name. A person's change
   * of those sets `byToolAt` back to null. Growth holds such a contact out of a live ad audience until a person lets it in.
   */
  madeByTool: z.boolean().optional(),
  byToolAt: instant.nullable().optional(),
  /**
   * Optional, as the two above: when that rail last changed what else a segment reads (the company, the job title, the
   * lead source) or brought the contact back from the archive. A person's change leaves it as it was, so Growth reads a
   * move past the value it last read as an assistant's change, and holds the contact as a Growth tool's change of those
   * fields is held.
   */
  fieldsByToolAt: instant.nullable().optional(),
  /**
   * Optional, what Growth's outreach reads (an older Fennec sends none of them, and an older Growth drops them):
   * `country` is the contact's location as Fennec keeps it (free text, "UK", "South Africa": Growth reads the country
   * from it); `phoneCountry` the country of their main number, never the number itself; `hasPhone` whether Fennec
   * holds any number for them; `doNotCall` Fennec's flag; `linkedinUrl` their profile; `emailStatus` Fennec's own
   * verdict on the address where it keeps one ("invalid" fails Growth's address check); `ownerEmail` the owner of
   * their newest lead, and `leadId` that lead.
   */
  country: z.string().max(200).nullable().optional(),
  phoneCountry: z.string().regex(/^[A-Z]{2}$/).nullable().optional(),
  hasPhone: z.boolean().optional(),
  doNotCall: z.boolean().optional(),
  linkedinUrl: webUrl.nullable().optional(),
  emailStatus: z.string().max(40).nullable().optional(),
  ownerEmail: email.nullable().optional(),
  leadId: id.nullable().optional(),
  /**
   * They asked: their newest lead came in through the company's own website (a form, a booking, a sign-up), not from a
   * prospect import, an acquisition run or a list. Growth's outreach reads it as "enquired"; a lead source never is.
   */
  inbound: z.boolean().optional(),
});

export type GrowthContact = z.infer<typeof growthContactSchema>;

export const growthContactsResponseSchema = z.object({
  contacts: boundedArray(growthContactSchema, GROWTH_CONTACTS_MAX_PAGE),
  /** The cursor to send next; the request's own when nothing was read. Null only when there was never one. */
  next: cursor.nullable(),
  /** More contacts changed before `horizon` than this page held: ask again with `next` at once. */
  more: z.boolean(),
  /**
   * Everything changed before this instant (Fennec's clock) is on this page or an earlier one. A contact a transaction
   * still open was changing is after it, and so on a later page.
   */
  horizon: instant,
  /** Fennec's clock when it answered: `asOf` minus `horizon` is how far behind the answer may be. */
  asOf: instant,
  /** The timeline kinds this Fennec writes; a Fennec that predates the list sends none, and takes only the first three. */
  timelineKinds: boundedArray(z.string().min(1).max(40), 40).optional(),
});

export type GrowthContactsResponse = z.infer<typeof growthContactsResponseSchema>;

/** A page of companies holds at most this many; a request may ask for more, and Fennec caps it. */
export const GROWTH_COMPANIES_MAX_PAGE = 500;
export const GROWTH_COMPANIES_DEFAULT_PAGE = 200;
/** An existence check names at most this many companies. */
export const GROWTH_COMPANIES_MAX_IDS = 500;

/** The companies door's request: the contacts door's, a cursor or the ids to check. */
export const growthCompaniesRequestSchema = z.object({
  cursor: cursor.nullable().optional(),
  limit: z.number().int().min(1).max(100_000).optional(),
  ids: boundedArray(id, GROWTH_COMPANIES_MAX_IDS, 1).optional(),
});

export type GrowthCompaniesRequest = z.infer<typeof growthCompaniesRequestSchema>;

/** A company as Growth may hold it: what groups people into an account, and nothing else (no notes, phone, owner or custom fields). */
export const growthCompanySchema = z.object({
  id,
  name: z.string().trim().min(1).max(300),
  /** The host of the company's website, or null. */
  websiteHost: z.string().min(1).max(253).nullable(),
  vertical: z.string().max(200).nullable(),
  /** Fennec's size picklist value, as stored. */
  companySize: z.string().max(100).nullable(),
  location: z.string().max(300).nullable(),
  /** A test record in Fennec: Growth keeps it out of every company figure and field. */
  isTest: z.boolean(),
  updatedAt: instant,
  /** The company in Fennec. The caller checks the origin. */
  url: webUrl,
});

export type GrowthCompany = z.infer<typeof growthCompanySchema>;

export const growthCompaniesResponseSchema = z.object({
  companies: boundedArray(growthCompanySchema, GROWTH_COMPANIES_MAX_PAGE),
  next: cursor.nullable(),
  more: z.boolean(),
  horizon: instant,
  asOf: instant,
});

export type GrowthCompaniesResponse = z.infer<typeof growthCompaniesResponseSchema>;
/**
 * Why Growth asks, only ever for what means "stop all mail to this address": the reader unsubscribed from everything,
 * marked a message as spam, their address bounced for good, or a person put it on Growth's do-not-mail list by hand.
 */
export const GROWTH_UNSUBSCRIBE_REASONS = ["unsubscribed", "complained", "bounced", "manual"] as const;
export type GrowthUnsubscribeReason = (typeof GROWTH_UNSUBSCRIBE_REASONS)[number];

export const growthUnsubscribeRequestSchema = z
  .object({
    /** Fennec's contact id, when Growth mirrors the person; else the address. */
    contactId: id.nullable().optional(),
    email: email.nullable().optional(),
    reason: z.enum(GROWTH_UNSUBSCRIBE_REASONS),
    /** When it happened in Growth. */
    at: instant,
  })
  .refine((v) => Boolean(v.contactId || v.email), "contact_or_email_expected");

export type GrowthUnsubscribeRequest = z.infer<typeof growthUnsubscribeRequestSchema>;

export const growthUnsubscribeResponseSchema = z.object({
  /** False: Fennec has nobody with that id or address. Nothing to do, and nothing to retry. */
  found: z.boolean(),
  contactId: id.nullable(),
  /** The flag as it stands now: the earlier time when it was set already. */
  unsubscribedAt: instant.nullable(),
  /** True only when this request set it. */
  changed: z.boolean(),
});

export type GrowthUnsubscribeResponse = z.infer<typeof growthUnsubscribeResponseSchema>;

/**
 * An unsubscribe taken back in Growth, by a person who can manage it or by the reader subscribing again. `at` is the
 * `at` of the ask it takes back: any ask later than it stands, whatever order the two arrive in. `liftedAt` is when it was
 * taken back and `liftedBy` the address of the person who did, null for the reader themselves; Fennec's audit log keeps
 * both. Never sent for an agent acting on its own.
 */
export const growthAllowEmailRequestSchema = z.object({ email, at: instant, liftedAt: instant, liftedBy: email.nullable() });
export type GrowthAllowEmailRequest = z.infer<typeof growthAllowEmailRequestSchema>;

/**
 * `allowed`: Fennec holds no unsubscribe for them now (this ask cleared it, or it was clear already). `kept`: it still
 * does, for a reason that is not the ask taken back, and a person lifts it in Fennec. `nobody`: Fennec has nobody at
 * that address.
 */
export const growthAllowEmailResponseSchema = z.object({ state: z.enum(["allowed", "kept", "nobody"]) });
export type GrowthAllowEmailResponse = z.infer<typeof growthAllowEmailResponseSchema>;

export const GROWTH_TIMELINE_KINDS = [
  "sent",
  "clicked",
  "answered",
  "visited",
  "signed_up",
  "downloaded",
  "task",
  // Lead scoring's marketing score (a field Fennec keeps, not an entry).
  "score",
  // Outreach (Growth's sequences): appended, so an older Fennec's answer still reads.
  "outreach_sent",
  "outreach_replied",
  "outreach_linkedin",
  "outreach_stopped",
  "outreach_reason",
] as const;
const eventFields = {
  /** Fennec's contact id. */
  contactId: id,
  campaignId: id,
  campaignName: z.string().trim().min(1).max(300),
  /** The campaign in Growth. */
  campaignUrl: webUrl,
  /** When the message was handed to the mail service, when the person first clicked, or when they answered. */
  at: instant,
};

/** A send or a click: what Growth reported before answers. */
const sentOrClickedSchema = z.object({ kind: z.enum(["sent", "clicked"]), ...eventFields });

/**
 * An answer to a survey the campaign's email asked: its score on its scale and band, the band in the survey's own words
 * ("Detractor", "Scored low"), the reader's words cut to 500 characters on a whole character, a link to it in Growth,
 * and `raise` when it is low (Fennec makes a follow-up task, one open per contact and survey). Once per answer: a
 * changed answer is not sent again. `surveyId` names the survey whatever it is called; a Growth that predates it sends
 * none, and its low answers each make their own task.
 */
export const growthAnswerSchema = z.object({
  answerId: id,
  surveyId: id.optional(),
  surveyName: z.string().trim().min(1).max(120),
  score: z.number().int().min(0).max(10),
  scaleMax: z.number().int().min(3).max(10),
  band: z.enum(["low", "middle", "high"]),
  bandWord: z.string().trim().min(1).max(40),
  comment: z.string().max(500),
  raise: z.boolean(),
  url: webUrl,
});
const answeredSchema = z.object({ kind: z.literal("answered"), ...eventFields, answer: growthAnswerSchema });

/**
 * A known person's visits to the company's own website on one UTC day, as one entry: how many, how many pages, where
 * they came from (at most five sources, in words: "LinkedIn", "the November newsletter"), the site's name, and a link to
 * their touches in Growth. Once per contact and day: a later delivery of the same day changes nothing.
 */
const visitedSchema = z.object({
  kind: z.literal("visited"),
  contactId: id,
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  at: instant,
  visits: z.number().int().min(1).max(10_000),
  pages: z.number().int().min(1).max(100_000),
  sources: boundedArray(z.string().trim().min(1).max(80), 5),
  site: z.string().trim().min(1).max(120),
  url: webUrl,
});
/** A sign-up on a Growth form (its page's name when it came through one), once per sign-up. */
const signedUpSchema = z.object({
  kind: z.literal("signed_up"),
  contactId: id,
  signupId: id,
  at: instant,
  formName: z.string().trim().min(1).max(300),
  pageName: z.string().trim().min(1).max(300).optional(),
  url: webUrl,
});

/**
 * A guide downloaded: the first download of one request for a guide (a file a person got by giving their address),
 * named by the request so Fennec writes it once however often it is delivered. Never a campaign's event and never a
 * sales touch. Growth sends these in batches of their own: a Fennec that predates the kind refuses the batch whole.
 */
export const growthDownloadedSchema = z.object({
  kind: z.literal("downloaded"),
  /** Fennec's contact id. */
  contactId: id,
  /** The request in Growth: the key Fennec writes the entry once by. */
  requestId: id,
  guideId: id,
  guideName: z.string().trim().min(1).max(300),
  /** The guide in Growth. */
  guideUrl: webUrl,
  /** When the person first downloaded it. */
  at: instant,
});

/**
 * A journey's step asks for a task on a person: made once per `taskRef` (Growth's id for it) however often it is
 * delivered, for the active person whose address is `assignEmail`, else the owner of the contact's most recently
 * changed open deal while they are an active person, else nobody; due `dueBusinessDays` business days on, at the close
 * of Fennec's business day (0: today's). Its words are `growthJourneyTask`'s.
 */
const taskSchema = z.object({
  kind: z.literal("task"),
  contactId: id,
  taskRef: id,
  at: instant,
  journeyId: id,
  journeyName: z.string().trim().min(1).max(300),
  /** The step's page in Growth. */
  url: webUrl,
  title: z.string().trim().min(1).max(200),
  body: z.string().max(2000),
  dueBusinessDays: z.number().int().min(0).max(30),
  assignEmail: email.nullable(),
});

/**
 * A person's marketing score (Growth's lead scoring): not a timeline entry but a field Fennec keeps, the newest `at`
 * winning; `score: null` clears it (they objected, were erased, or scoring was turned off). Sent only to a Fennec whose
 * contacts answer lists `score` in `timelineKinds`.
 */
const scoreSchema = z.object({
  kind: z.literal("score"),
  /** Fennec's. */
  contactId: id,
  /** When Growth worked it out. */
  at: instant,
  score: z.number().int().min(-100_000).max(100_000).nullable(),
  /** The threshold's name, or null. */
  band: z.string().trim().min(1).max(40).nullable(),
  /** The person's score page in Growth. */
  url: webUrl.nullable(),
});

/**
 * Outreach on the timeline (Growth's sequences, a person writing from their own mailbox): an email or a WhatsApp
 * message that went (`outreach_sent`, a sales touch Fennec counts as it counts a synced email, moving a lead on by its
 * own rule), a reply (`outreach_replied`), a LinkedIn touch a member made (`outreach_linkedin`, as `log_outreach`
 * writes one), why a sequence stopped (`outreach_stopped`), and why now (`outreach_reason`, a note, not a touch). Once
 * per `ref` (Growth's `enrolment:step:kind`, or `reason:<id>`) however often a batch is delivered. `senderEmail` is the
 * member whose mailbox or hand it was, credited when Fennec knows them as an active person. Growth sends these only to
 * a Fennec whose contacts answer lists the kinds.
 */
const outreachFields = {
  contactId: id,
  ref: z.string().min(3).max(200),
  at: instant,
  /** The sequence's name, or the reason's source for `outreach_reason`. */
  sequenceName: z.string().trim().min(1).max(300),
  /** The person's page in Growth's outreach. */
  url: webUrl,
  senderEmail: email.nullable(),
  /** The email's subject, the stop's reason in words, the reason's text: what the entry says beyond its title. */
  words: z.string().max(500).nullable(),
};
const outreachChannel = z.enum(["email", "whatsapp"]);
/**
 * The email's own Message-ID, as its header writes it (`<...@...>`): what Fennec's mailbox sync keys a message by, so an
 * email both apps saw is on the timeline once, whichever told it first. Absent from an older Growth, and for WhatsApp.
 */
const outreachMessage = { channel: outreachChannel, messageId: z.string().trim().min(3).max(1000).nullable().optional() };
const outreachSentSchema = z.object({ kind: z.literal("outreach_sent"), ...outreachFields, ...outreachMessage });
const outreachRepliedSchema = z.object({ kind: z.literal("outreach_replied"), ...outreachFields, ...outreachMessage });
const outreachLinkedinSchema = z.object({ kind: z.literal("outreach_linkedin"), ...outreachFields });
const outreachStoppedSchema = z.object({ kind: z.literal("outreach_stopped"), ...outreachFields });
const outreachReasonSchema = z.object({ kind: z.literal("outreach_reason"), ...outreachFields });

/** The outreach kinds, for a reader that writes them its own way. */
export const GROWTH_OUTREACH_KINDS = ["outreach_sent", "outreach_replied", "outreach_linkedin", "outreach_stopped", "outreach_reason"] as const;

export const growthTimelineEventSchema = z.discriminatedUnion("kind", [
  sentOrClickedSchema,
  answeredSchema,
  visitedSchema,
  signedUpSchema,
  growthDownloadedSchema,
  taskSchema,
  scoreSchema,
  outreachSentSchema,
  outreachRepliedSchema,
  outreachLinkedinSchema,
  outreachStoppedSchema,
  outreachReasonSchema,
]);

export type GrowthTimelineEvent = z.infer<typeof growthTimelineEventSchema>;
export type GrowthAnsweredEvent = z.infer<typeof answeredSchema>;
export type GrowthVisitedEvent = z.infer<typeof visitedSchema>;
export type GrowthSignedUpEvent = z.infer<typeof signedUpSchema>;
export type GrowthTaskEvent = z.infer<typeof taskSchema>;
export type GrowthDownloadedEvent = z.infer<typeof growthDownloadedSchema>;
export type GrowthOutreachEvent = Extract<GrowthTimelineEvent, { kind: (typeof GROWTH_OUTREACH_KINDS)[number] }>;
export type GrowthScoreEvent = z.infer<typeof scoreSchema>;
/** A campaign's event: a send, a click or an answer (each names the campaign it came from). */
export type GrowthCampaignEvent = Exclude<GrowthTimelineEvent, GrowthDownloadedEvent | GrowthVisitedEvent | GrowthSignedUpEvent | GrowthTaskEvent | GrowthOutreachEvent | GrowthScoreEvent>;

/** A marketing score's words, written once for both ends: "Marketing score 64, Sales-ready". */
export function growthScoreWords(event: Pick<GrowthScoreEvent, "score" | "band">): string {
  if (event.score === null) return "No marketing score";
  return event.band ? `Marketing score ${event.score}, ${event.band}` : `Marketing score ${event.score}`;
}

/** An outreach entry's title, written once for both ends. */
export function growthOutreachTitle(event: Pick<GrowthOutreachEvent, "kind" | "sequenceName"> & { channel?: "email" | "whatsapp" }): string {
  const by = event.channel === "whatsapp" ? "WhatsApp" : "Email";
  switch (event.kind) {
    case "outreach_sent":
      return `${by} sent from ${event.sequenceName} (Swift)`.slice(0, 300);
    case "outreach_replied":
      return `Replied to ${event.sequenceName} (Swift)`.slice(0, 300);
    case "outreach_linkedin":
      return `LinkedIn, in ${event.sequenceName} (Swift)`.slice(0, 300);
    case "outreach_stopped":
      return `Outreach stopped: ${event.sequenceName} (Swift)`.slice(0, 300);
    case "outreach_reason":
      return `Why now (Swift): ${event.sequenceName}`.slice(0, 300);
  }
}

export const growthTimelineBatchSchema = z.object({
  /** Growth's name for this delivery: the same batch delivered twice is taken once. */
  batchId: id,
  events: boundedArray(growthTimelineEventSchema, GROWTH_TIMELINE_MAX_EVENTS, 1),
});

export type GrowthTimelineBatch = z.infer<typeof growthTimelineBatchSchema>;

/** Fennec's receipt for a batch (its signed-webhook shell's 202): stored, or a replay of one it has already. */
export const growthTimelineReceiptSchema = z.object({ accepted: z.literal(true), replay: z.boolean() });

/** The timeline row's words, written once for both ends. */
export function growthTimelineTitle(
  event:
    | { kind: "sent" | "clicked"; campaignName: string }
    | { kind: "answered"; campaignName: string; answer: Pick<GrowthAnsweredEvent["answer"], "surveyName" | "score" | "scaleMax"> }
    | Pick<GrowthVisitedEvent, "kind" | "visits" | "pages" | "sources" | "site">
    | Pick<GrowthSignedUpEvent, "kind" | "formName" | "pageName">
    | { kind: "downloaded"; guideName: string },
): string {
  if (event.kind === "downloaded") return `Downloaded: ${event.guideName}`;
  if (event.kind === "answered") return `Answered ${event.answer.surveyName}: ${event.answer.score} of ${event.answer.scaleMax}`;
  if (event.kind === "visited") {
    const times = event.visits === 1 ? "once" : `${event.visits} times`;
    const pages = event.pages === 1 ? "1 page" : `${event.pages} pages`;
    const from = event.sources.length ? `, from ${event.sources.length === 1 ? event.sources[0] : `${event.sources.slice(0, -1).join(", ")} and ${event.sources.at(-1)}`}` : "";
    return `Visited ${event.site} ${times}, ${pages}${from}`.slice(0, 300);
  }
  if (event.kind === "signed_up") return `Signed up on ${event.pageName ?? event.formName}`.slice(0, 300);
  return event.kind === "sent" ? `Sent: ${event.campaignName}` : `Clicked in ${event.campaignName}`;
}

export const growthDealsRequestSchema = z.object({
  /** Where the last page ended (its `next`); null or absent: from the beginning. */
  cursor: cursor.nullable().optional(),
  /** How many to answer at most. Fennec caps it at `GROWTH_DEALS_MAX_PAGE`. */
  limit: z.number().int().min(1).max(100_000).optional(),
  /** Instead of a page: which of these deals Fennec still has. The cursor is then ignored. */
  ids: boundedArray(id, GROWTH_DEALS_MAX_IDS, 1).optional(),
});

export type GrowthDealsRequest = z.infer<typeof growthDealsRequestSchema>;

export const GROWTH_DEAL_STATUSES = ["open", "won", "lost"] as const;

export const growthDealSchema = z.object({
  /** Fennec's deal id: the key Growth mirrors by. */
  id,
  title: z.string().max(300),
  status: z.enum(GROWTH_DEAL_STATUSES),
  /** In hundredths of the currency, as Fennec keeps every currency whatever its own minor unit (1,000 JPY is 100000); null when the deal has no value. */
  valueMinor: z.number().int().nullable(),
  /** Three letters (ISO 4217). */
  currency: z.string().regex(/^[A-Z]{3}$/),
  openedAt: instant,
  wonAt: instant.nullable(),
  lostAt: instant.nullable(),
  /** When its contract was signed (in Corsac), when it was. */
  signedAt: instant.nullable(),
  /** Fennec's contact ids of the deal's people: its primary contact first. */
  contactIds: boundedArray(id, 50),
  companyId: id.nullable(),
  companyName: z.string().max(300).nullable(),
  /** A test record (its own flag, or its company's): Growth leaves it out of every figure. */
  isTest: z.boolean(),
  updatedAt: instant,
  /** The deal in Fennec. The caller checks the origin. */
  url: webUrl,
  /** Its pipeline and stage (the page's `pipelines`), and when it entered that stage; absent from an older Fennec. */
  pipelineId: id.nullable().optional(),
  stageId: id.nullable().optional(),
  stageEnteredAt: instant.nullable().optional(),
});

export type GrowthDeal = z.infer<typeof growthDealSchema>;

/** A pipeline with its stages, in Fennec's order; an archived one keeps its name so history still reads. */
export const growthPipelineSchema = z.object({
  id,
  name: z.string().trim().min(1).max(200),
  archived: z.boolean(),
  stages: boundedArray(
    z.object({ id, name: z.string().trim().min(1).max(200), position: z.number().int(), won: z.boolean(), lost: z.boolean(), archived: z.boolean() }),
    200,
  ),
});
/** A stage of the leads bucket (`leadStage` on a contact is its key). */
export const growthLeadStageSchema = z.object({ key: z.string().min(1).max(120), name: z.string().trim().min(1).max(200), position: z.number().int() });

export type GrowthPipeline = z.infer<typeof growthPipelineSchema>;
export type GrowthLeadStage = z.infer<typeof growthLeadStageSchema>;

export const growthDealsResponseSchema = z.object({
  deals: boundedArray(growthDealSchema, GROWTH_DEALS_MAX_PAGE),
  /** The cursor to send next; the request's own when nothing was read. Null only when there was never one. */
  next: cursor.nullable(),
  /** More deals changed before `horizon` than this page held: ask again with `next` at once. */
  more: z.boolean(),
  /** Everything changed before this instant (Fennec's clock) is on this page or an earlier one. */
  horizon: instant,
  asOf: instant,
  /** Fennec's default currency and business time zone, so Growth's months are Fennec's months. */
  defaultCurrency: z.string().regex(/^[A-Z]{3}$/),
  timeZone: z.string().min(1).max(64),
  /** Every pipeline and lead stage, archived ones marked (a few dozen rows); absent from an older Fennec. */
  pipelines: boundedArray(growthPipelineSchema, 100).optional(),
  leadStages: boundedArray(growthLeadStageSchema, 100).optional(),
});

export type GrowthDealsResponse = z.infer<typeof growthDealsResponseSchema>;

/**
 * The task Fennec makes for a raised (low) answer, worded once for both ends: who scored what, their words, the link, and
 * the answer's id as `Ref <id>.`, which is how Fennec makes it once however often the answer is delivered. With the
 * survey's id the body also says `Survey <id>.`, which is how Fennec finds the contact's open task for that survey and
 * adds a later low score to it (`growthFollowUpMore`) instead of making another.
 */
export function growthFollowUpTask(event: Pick<GrowthAnsweredEvent, "answer">): { title: string; body: string } {
  const a = event.answer;
  return {
    title: `Low score on ${a.surveyName}: ${a.score} of ${a.scaleMax}`.slice(0, 200),
    body: `${a.surveyId ? `${growthSurveyMarker(a.surveyId)}\n\n` : ""}${answerLines(a)}`,
  };
}

/** What a later low score on the same survey adds to the contact's open task: the score, their words, link and `Ref`. */
export function growthFollowUpMore(event: Pick<GrowthAnsweredEvent, "answer">): string {
  const a = event.answer;
  return `\n\nLater, ${a.score} of ${a.scaleMax}. ${answerLines(a)}`;
}

/**
 * A journey's task, worded once for both ends: the step's title, then its words, the journey and a link to the step,
 * and `Ref <taskRef>.`, which is how Fennec makes it once however often it is delivered.
 */
export function growthJourneyTask(event: Pick<GrowthTaskEvent, "title" | "body" | "journeyName" | "url" | "taskRef">): { title: string; body: string } {
  const words = event.body.trim() ? `${event.body.trim()}\n\n` : "";
  return { title: event.title.trim().slice(0, 200), body: `${words}From the journey ${event.journeyName}: ${event.url}\n\n${growthTaskMarker(event.taskRef)}` };
}

/** A journey task's marker in its body: one task per reference. */
export const growthTaskMarker = (taskRef: string): string => `Ref ${taskRef}.`;

/** The surveys' marker in a task's body, for the contact's open task on that survey. */
export const growthSurveyMarker = (surveyId: string): string => `Survey ${surveyId}.`;

function answerLines(a: GrowthAnsweredEvent["answer"]): string {
  const words = a.comment.trim() ? `They wrote: "${a.comment.trim()}"\n\n` : "They left no words.\n\n";
  return `${words}Their answer: ${a.url}\n\nRef ${a.answerId}.`;
}

/** What a mention carries to Fennec at most: its words are a stranger's, cut here, and never more than this. */
export const GROWTH_MENTION_WORDS_MAX = 2000;
const mentionWords = z.string().max(GROWTH_MENTION_WORDS_MAX);

/**
 * A lead from a mention: who wrote it (their public name and handle, their profile's address), what they wrote, where
 * (the source by name), the link to it and to the item in Growth. An email address only when the person making the lead
 * typed one (Growth never guesses one). `staffEmail` is the person who pressed Make a lead, who owns the lead in Fennec
 * when Fennec knows them; `leadSource` is Growth's setting, kept by Fennec only when it is on Fennec's own list.
 */
export const growthLeadRequestSchema = z.object({
  mentionId: id,
  itemUrl: webUrl,
  mentionUrl: webUrl,
  /** The source by name: "Bluesky", "Hacker News". */
  source: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(200),
  handle: z.string().trim().max(200).nullable(),
  profileUrl: webUrl.nullable(),
  company: z.string().trim().max(300).nullable(),
  email: email.nullable(),
  words: mentionWords,
  staffEmail: email.nullable().optional(),
  leadSource: z.string().trim().max(200).nullable().optional(),
  /** A line of the presser's own, put first in the lead's message. */
  note: z.string().trim().max(500).nullable().optional(),
});
export type GrowthLeadRequest = z.infer<typeof growthLeadRequestSchema>;

/**
 * The lead, and whether this call made it (false: the same mention asked again, the same lead; or the email address
 * Growth sent already had an open lead, which this mention joined, as Culpeo's chats do).
 */
export const growthLeadResponseSchema = z.object({ leadId: id, contactId: id, url: webUrl, created: z.boolean() });
export type GrowthLeadResponse = z.infer<typeof growthLeadResponseSchema>;

/**
 * A lead from a person Growth holds and Fennec does not (a sign-up, an import, one typed in): what a seller would have
 * retyped. Their address is who they are: Fennec finds its contact by it, fills only what is blank, and a person who has
 * a lead already keeps that one. `doNotMail` is why Growth's do-not-mail list holds the address, so the contact is never
 * a moment in Fennec without it; it only ever sets Fennec's unsubscribe. Answers as a mention's lead does.
 */
export const growthPersonLeadRequestSchema = z.object({
  /** Growth's id and page for them. */
  personId: id,
  personUrl: webUrl,
  email,
  firstName: z.string().trim().min(1).max(200),
  lastName: z.string().trim().max(200).nullable(),
  company: z.string().trim().max(300).nullable(),
  /** How Growth came to hold them, in its words: "Signed up on a form". */
  arrived: z.string().trim().min(1).max(200),
  note: z.string().trim().max(500).nullable(),
  /** Who pressed: the lead's owner when Fennec knows them as a person. */
  staffEmail: email,
  doNotMail: z.object({ reason: z.enum(GROWTH_UNSUBSCRIBE_REASONS), at: instant }).nullable(),
});
export type GrowthPersonLeadRequest = z.infer<typeof growthPersonLeadRequestSchema>;

/** A note on a contact Growth mirrors: what someone wrote, with the link and who heard it (`staffEmail`). */
export const growthNoteRequestSchema = z.object({
  mentionId: id,
  contactId: id,
  /** The note: the person's own line, if any, then what was written. */
  body: z.string().trim().min(1).max(GROWTH_MENTION_WORDS_MAX),
  itemUrl: webUrl,
  /** The source by name, for the note's title ("From a mention on Bluesky"). */
  source: z.string().trim().min(1).max(80),
  staffEmail: email.nullable().optional(),
});
export type GrowthNoteRequest = z.infer<typeof growthNoteRequestSchema>;

export const growthNoteResponseSchema = z.object({ activityId: id, created: z.boolean() });
export type GrowthNoteResponse = z.infer<typeof growthNoteResponseSchema>;

/** The title of the lead's activity and of the note on the contact, written once for both ends. */
export const growthMentionTitle = (source: string): string => `From a mention on ${source}`;

/** Fennec's refusal, in words a person reads as they are ("That person is not one of Fennec's people"). */
const refusal = z.object({ ok: z.literal(false), reason: z.string().min(1).max(80), words: z.string().min(1).max(500) });

/** How many people one snapshot carries at most, across its sequences. */
export const GROWTH_HAND_OVER_MAX_PEOPLE = 20_000;

const handedStepSchema = z.object({
  position: z.number().int().min(0).max(50),
  delayBusinessDays: z.number().int().min(0).max(60),
  templateSlug: z.string().min(1).max(200),
  /** The template's subject and body as plain text, with Fennec's variables as written (`{{firstName}}`). */
  subject: z.string().max(500),
  body: z.string().max(20_000),
});

const handedEnrolmentSchema = z.object({
  id,
  contactId: id,
  dealId: id.nullable(),
  /** The step they were at (its position). */
  currentStep: z.number().int().min(0).max(50),
  /** When that step was due in Fennec, kept by Growth (or as soon as started, if past). */
  nextRunAt: instant.nullable(),
});

export const growthHandedSequenceSchema = z.object({
  id,
  slug: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1000).nullable(),
  isActive: z.boolean(),
  steps: boundedArray(handedStepSchema, 50),
  enrolments: boundedArray(handedEnrolmentSchema, GROWTH_HAND_OVER_MAX_PEOPLE),
});
export type GrowthHandedSequence = z.infer<typeof growthHandedSequenceSchema>;

export const growthSequencesRequestSchema = z.object({ actorEmail: email });
export const growthSequencesResponseSchema = z.object({
  /** When the hand-over happened, or null while Fennec still sends its own sequences. */
  handedAt: instant.nullable(),
  sequences: boundedArray(growthHandedSequenceSchema, 200),
});
export type GrowthSequencesResponse = z.infer<typeof growthSequencesResponseSchema>;

export const growthHandOverRequestSchema = z.object({ actorEmail: email });
export const growthHandOverResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), replay: z.boolean(), handedAt: instant, sequences: boundedArray(growthHandedSequenceSchema, 200) }),
  refusal,
]);
export type GrowthHandOverResponse = z.infer<typeof growthHandOverResponseSchema>;

/** Fennec's automation enrolled someone in a handed-over sequence: Growth enters them as a rule's entry. */
export const fennecEnrolRequestSchema = z.object({
  /** Fennec's own once-key (its job's), so a retried delivery enters nobody twice. */
  key: z.string().min(1).max(200),
  sequenceId: id,
  contactId: id,
  dealId: id.nullable(),
  at: instant,
});
export type FennecEnrolRequest = z.infer<typeof fennecEnrolRequestSchema>;

/** Fennec's automation stopped someone (by contact, or by deal's contacts): Growth stops their enrolments. */
export const fennecStopRequestSchema = z
  .object({
    key: z.string().min(1).max(200),
    contactId: id.nullable(),
    dealId: id.nullable(),
    reason: z.string().trim().min(1).max(200),
    at: instant,
    /** The Fennec person who pressed Stop, when a person did and not a rule; an older Growth drops it. */
    actorEmail: email.optional(),
  })
  .refine((v) => v.contactId !== null || v.dealId !== null, "contact_or_deal_expected");
export type FennecStopRequest = z.infer<typeof fennecStopRequestSchema>;

/** How many of each list one answer carries. */
export const FENNEC_PERSON_MAX = { topics: 50, segments: 50, campaigns: 5, journeys: 10, enrolments: 10, sequences: 100 } as const;

const personName = z.string().min(1).max(300);
/** A line of one list: what it is, where it opens in Growth, how it stands (Growth's words) and since when. */
const personLineSchema = z.object({ name: personName, url: webUrl, words: z.string().max(500), at: instant.nullable() });
export type GrowthPersonLine = z.infer<typeof personLineSchema>;

export const fennecPersonRequestSchema = z.object({ contactId: id, actorEmail: email });
export type FennecPersonRequest = z.infer<typeof fennecPersonRequestSchema>;

export const fennecPersonResponseSchema = z.discriminatedUnion("known", [
  /** Growth has not read this contact from Fennec (it reads every few minutes). */
  z.object({ known: z.literal(false) }),
  z.object({
    known: z.literal(true),
    url: webUrl,
    /** Why no marketing mail goes to their address, in words; null when nothing stops it. */
    doNotMail: z.string().max(300).nullable(),
    /** The topics they are subscribed to. */
    topics: boundedArray(personName, FENNEC_PERSON_MAX.topics),
    segments: boundedArray(z.object({ name: personName, url: webUrl }), FENNEC_PERSON_MAX.segments),
    /** The last campaigns and journey emails they were sent, newest first. */
    campaigns: boundedArray(personLineSchema, FENNEC_PERSON_MAX.campaigns),
    journeys: boundedArray(personLineSchema, FENNEC_PERSON_MAX.journeys),
    /** Their outreach, those going on first. `live`: waiting, active or paused, so a Stop ends it. */
    enrolments: boundedArray(personLineSchema.extend({ live: z.boolean() }), FENNEC_PERSON_MAX.enrolments),
    /** The sequences the asker may add them to, or why they may add nobody. */
    add: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), sequences: boundedArray(z.object({ id, name: personName }), FENNEC_PERSON_MAX.sequences) }), refusal]),
  }),
]);
export type FennecPersonResponse = z.infer<typeof fennecPersonResponseSchema>;

export const fennecSequenceAddRequestSchema = z.object({
  /** Once per press: a repeat with the same key adds nobody twice. */
  key: z.string().min(1).max(200),
  actorEmail: email,
  contactId: id,
  /** Growth's own id, from `add.sequences`. */
  sequenceId: id,
  /** Why now, in the asker's words: Growth asks one of everybody written to cold, and their first email may use it. */
  reason: z.string().trim().max(500).nullable(),
});
export type FennecSequenceAddRequest = z.infer<typeof fennecSequenceAddRequestSchema>;

export const fennecSequenceAddResponseSchema = z.discriminatedUnion("ok", [
  /** `waiting`: nothing is sent before a person lets them in (or a place opens), at `url` in Growth. */
  z.object({ ok: z.literal(true), outcome: z.enum(["entered", "waiting"]), words: z.string().min(1).max(500), url: webUrl }),
  refusal,
]);
export type FennecSequenceAddResponse = z.infer<typeof fennecSequenceAddResponseSchema>;

/**
 * A deal or a company as Growth holds it, for Fennec's deal and company pages (asked as a Fennec person opens one): the touch that brought it, the latest touches of its people and their outreach. Reading changes
 * nothing, and no amount of money is here. A deal's outreach is stopped by `sequence.stop` with its `dealId`, a
 * company's with one stop per person this answer names.
 */
/** How many of each list one answer carries. */
export const FENNEC_RECORD_MAX = { touches: 8, outreach: 50 } as const;

export const fennecRecordRequestSchema = z.object({ kind: z.enum(["deal", "company"]), id, actorEmail: email });
export type FennecRecordRequest = z.infer<typeof fennecRecordRequestSchema>;

/** A touch: what the person did (`name`), where it opens in Growth, its channel (`words`), when, and who. */
const recordTouchSchema = personLineSchema.extend({ person: personName });
export type GrowthRecordTouch = z.infer<typeof recordTouchSchema>;

export const fennecRecordResponseSchema = z.discriminatedUnion("known", [
  /** Growth has not read this deal or company from Fennec (it reads every few minutes). */
  z.object({ known: z.literal(false) }),
  z.object({
    known: z.literal(true),
    /** Its page in Growth, or null where the asker may not open it (a deal's page there shows revenue). */
    url: webUrl.nullable(),
    /** What brought it: the first touch of its people (a deal's, before it was opened), or null when none was seen. */
    source: recordTouchSchema.nullable(),
    /** The latest touches of its people, newest first, and how many there are in all. */
    touches: boundedArray(recordTouchSchema, FENNEC_RECORD_MAX.touches),
    touchCount: z.number().int().min(0),
    /** Its people's outreach, those going on first: the sequence, who (by Fennec's contact id) and how it stands. */
    outreach: boundedArray(personLineSchema.extend({ contactId: id, person: personName, live: z.boolean() }), FENNEC_RECORD_MAX.outreach),
  }),
]);
export type FennecRecordResponse = z.infer<typeof fennecRecordResponseSchema>;
