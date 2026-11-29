import { boolean, date, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * The brain's tables (0064, 0065, 0066, 0076, 0081, 0084, 0087, 0102). Mirrors their columns (lib/db/schema.int.test.ts holds the two
 * together); the constraints live in the SQL.
 */
export const BRAIN_CAPABILITIES = ["listen", "followup", "brief", "garden", "page", "moments"] as const;
export type BrainCapability = (typeof BRAIN_CAPABILITIES)[number];

export type BrainRunStatus = "running" | "done" | "stopped" | "failed";

/** What one question to the model came to (0080): lib/brain/runs.ts `QUESTION_OUTCOMES` says each in words. */
export type QuestionOutcome = "not-behind" | "written" | "proposed" | "partial" | "unfit" | "wrong-shape" | "refused" | "no-answer";

/** One question a run asked (0080), ids and counts only: no page text but the model's one-line reason. */
export interface QuestionRecord {
  /** The page asked about. */
  pageId: string;
  /** The versions read for it together, hashed: a later run tells the same question from a new one by it. */
  set: string;
  outcome: QuestionOutcome;
  /** The model's edits that fit the page, written or proposed. */
  edits: number;
  /** Its edits that did not fit: the text to find not in the page word for word, or in it more than once, or not usable at all. */
  unfit: number;
  /** The model's one-line reason, where it gave one. */
  reason: string | null;
  /** Why the edits that fit were not filed (`refused`): the write path's code, or `held` while the space's most suggestions wait. */
  refusal: string | null;
}
export type BrainItemKind = "version" | "proposal" | "page-proposal" | "comment" | "notice" | "purge" | "trash" | "draft";

export const brainSettings = pgTable(
  "brain_settings",
  {
    organisationId: text("organisation_id").notNull(),
    capability: text("capability").notNull().$type<BrainCapability>(),
    enabled: boolean("enabled").notNull(),
    /** NULL: the capability's own default (lib/brain/settings.ts). */
    runCap: integer("run_cap"),
    options: jsonb("options").notNull().default({}).$type<Record<string, unknown>>(),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.capability] })],
);

export const brainSpaceSettings = pgTable(
  "brain_space_settings",
  {
    organisationId: text("organisation_id").notNull(),
    spaceId: text("space_id").notNull(),
    capability: text("capability").notNull().$type<BrainCapability>(),
    enabled: boolean("enabled").notNull(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.capability] })],
);

export const brainOrgSettings = pgTable("brain_org_settings", {
  organisationId: text("organisation_id").primaryKey(),
  identityUserId: text("identity_user_id"),
  madeHere: boolean("made_here").notNull().default(false),
  runLogDays: integer("run_log_days").notNull().default(90),
  /** Which calls Arctic last said it holds for the organisation, and when (0076): Arctic's state, not a setting. */
  arcticCalls: text("arctic_calls").$type<"shared" | "matched">(),
  arcticCallsAt: timestamp("arctic_calls_at", { withTimezone: true }),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The agents a manager chose to read the brain's daily report (0102; lib/brain/report-readers.ts). */
export const brainReportReaders = pgTable(
  "brain_report_readers",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    grantedBy: text("granted_by").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId] })],
);

export const brainRuns = pgTable("brain_runs", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  capability: text("capability").notNull().$type<BrainCapability>(),
  spaceId: text("space_id"),
  slot: text("slot").notNull(),
  actorId: text("actor_id").notNull(),
  status: text("status").notNull().default("running").$type<BrainRunStatus>(),
  reason: text("reason"),
  readVersionIds: text("read_version_ids").array().notNull().default([]),
  aiCalls: integer("ai_calls").notNull().default(0),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  /** Why the run's latest model call failed, NULL once one answers (0075; lib/brain/runs.ts `AI_FAILURE_WORDS`). */
  aiFailure: text("ai_failure"),
  /** What each question to the model came to, in order; NULL for a run that recorded none (0080; lib/brain/runs.ts `recordQuestion`). */
  questions: jsonb("questions").$type<QuestionRecord[]>(),
  /** Pages searched by meaning that found nothing to suggest, as `<page id>:<version>` (0080; lib/brain/garden/run.ts `relatedByMeaning`). */
  relatedMisses: text("related_misses").array(),
  made: integer("made").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const brainItems = pgTable("brain_items", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  runId: text("run_id").notNull(),
  kind: text("kind").notNull().$type<BrainItemKind>(),
  spaceId: text("space_id"),
  pageId: text("page_id"),
  versionId: text("version_id"),
  proposalId: text("proposal_id"),
  contentHash: text("content_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type BrainCallStatus = "waiting" | "placed" | "withdrawn";

/** What a call's page is made from (0065): never its transcript or timed lines. */
export interface BrainCallPayload {
  title: string;
  startedAt: string;
  durationSec: number;
  sourceUrl: string | null;
  attendees: Array<{ email: string; name: string | null; external: boolean }>;
  summary: { tldr: string; decisions: string[]; actionItems: Array<{ text: string; owner: string | null }>; topics: string[] } | null;
  notes: string | null;
  /**
   * A phone call from Cape (H14, 0087): what its page says beyond the fields above, as Cape's read answers it
   * (`@codefox/shared/contracts/library-cape.ts`). The other party is the Fennec contact Cape holds them as, by id: a
   * call has no address. Absent on an Arctic call.
   */
  phone?: { direction: "inbound" | "outbound"; contactId: string | null; outcome: string | null; summary: string[]; followUp: string | null; note: string | null };
}

/** What a waiting call waits on (0076): a company Fennec named that has no space here, or a space the brain may not file in. */
export interface BrainCallWaitingOn {
  companies?: Array<{ id: string; name: string }>;
  spaces?: string[];
}

export const brainCalls = pgTable(
  "brain_calls",
  {
    organisationId: text("organisation_id").notNull(),
    meetingId: text("meeting_id").notNull(),
    status: text("status").notNull().$type<BrainCallStatus>(),
    payload: jsonb("payload").$type<BrainCallPayload>(),
    contentHash: text("content_hash"),
    waitingFor: text("waiting_for"),
    emittedAt: timestamp("emitted_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    placeAfter: timestamp("place_after", { withTimezone: true }),
    forgetAt: timestamp("forget_at", { withTimezone: true }),
    /** Shared with the whole organisation in Arctic (0076); every call held before 0076 was. */
    shared: boolean("shared").notNull().default(true),
    waitingOn: jsonb("waiting_on").$type<BrainCallWaitingOn>(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.meetingId] })],
);

export const brainCallPages = pgTable(
  "brain_call_pages",
  {
    organisationId: text("organisation_id").notNull(),
    meetingId: text("meeting_id").notNull(),
    spaceId: text("space_id").notNull(),
    /** NULL in the space for calls with no company (0076). */
    companyId: text("company_id"),
    dealId: text("deal_id"),
    pageId: text("page_id"),
    pageProposalId: text("page_proposal_id"),
    filedVersion: integer("filed_version"),
    filedHash: text("filed_hash"),
    /** The brain's own last text for this page (0100), what a later push is merged against; NULL on a row from before. */
    filedMarkdown: text("filed_markdown"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.meetingId, t.spaceId] })],
);

/** The brain's own last text for a page it keeps that has no row of its own to hold it (0100): a briefing. */
export const brainFiledTexts = pgTable("brain_filed_texts", {
  organisationId: text("organisation_id").notNull(),
  pageId: text("page_id").primaryKey(),
  filedMarkdown: text("filed_markdown").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type BrainCallLoadStatus = "counted" | "running" | "stopped" | "done" | "failed";

/** Past calls loaded from Arctic (0076): counted, then started by a person, then run a page at a time. */
export const brainCallLoads = pgTable("brain_call_loads", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  status: text("status").notNull().$type<BrainCallLoadStatus>(),
  since: date("since", { mode: "string" }),
  calls: text("calls").notNull().$type<"shared" | "matched">(),
  total: integer("total").notNull(),
  sent: integer("sent").notNull().default(0),
  cursor: text("cursor"),
  pages: integer("pages").notNull().default(0),
  reason: text("reason"),
  countedBy: text("counted_by"),
  startedBy: text("started_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  /** What the count found of the calls it would send whose company has no space here (0083): numbers only. */
  withoutSpace: jsonb("without_space").$type<CallsWithoutSpace>(),
});

/**
 * Of the calls a count of past calls would send (0083): how many it could ask Fennec about (`checked`), how many have
 * someone Fennec files under a company with no space here (`calls`), how many of those have no company with a space at
 * all (`only`), and how many such companies there are (`companies`); how many addresses Arctic named were left out as
 * not addresses (`dropped`), and why it stopped short of every call (`stopped`); or why it could not say (`unknown`).
 */
export type CallsWithoutSpace =
  | { checked: number; calls: number; only: number; companies: number; dropped?: number; stopped?: "fennec" | "deadline" }
  | { unknown: string };

export type FollowupTrigger = "question" | "finished" | "asked";
export type FollowupState = "draft" | "sent" | "discarded";

/** One citation of a follow-up's point (0066): the room item, the page and the version the room showed, and the quote. */
export interface FollowupCitation {
  itemId: string;
  item: string;
  pageId: string;
  title: string;
  kind: "doc" | "file" | "artifact";
  versionId: string;
  version: number;
  quote: string;
}

/** A point of a follow-up draft, the question it answers (by id) if any, and what it rests on. */
export interface FollowupPoint {
  text: string;
  questionId: string | null;
  citations: FollowupCitation[];
}

/** A follow-up the brain drafted for a room's reader (0066): never sent by Library; a person sends or discards it. */
export const brainFollowups = pgTable("brain_followups", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  inviteeId: text("invitee_id").notNull(),
  trigger: text("trigger").notNull().$type<FollowupTrigger>(),
  questionId: text("question_id"),
  visitId: text("visit_id"),
  runId: text("run_id").notNull(),
  state: text("state").notNull().default("draft").$type<FollowupState>(),
  /** What the brain wrote. */
  draft: text("draft").notNull(),
  /** What a person sent; null until it is sent. */
  body: text("body"),
  points: jsonb("points").notNull().default([]).$type<FollowupPoint[]>(),
  /** The questions its points answer. */
  answers: text("answers").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  decidedBy: text("decided_by"),
  sentVia: text("sent_via").$type<"answer" | "mail">(),
  replyId: text("reply_id"),
});

export type SuiteEventInboxStatus = "queued" | "done" | "no-place" | "skipped" | "parked";

/**
 * Each suite event Admin delivered for a moment that was on (0084): kept once by (product, event id),
 * ids and enum-like facts only, with what the moment made of it.
 */
export const suiteEventInbox = pgTable(
  "suite_event_inbox",
  {
    product: text("product").notNull().$type<"fennec" | "arctic" | "corsac" | "cape">(),
    eventId: text("event_id").notNull(),
    organisationId: text("organisation_id").notNull(),
    moment: text("moment").notNull(),
    type: text("type").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    subject: jsonb("subject").notNull().$type<Record<string, string>>(),
    data: jsonb("data").notNull().$type<Record<string, unknown>>(),
    status: text("status").notNull().default("queued").$type<SuiteEventInboxStatus>(),
    result: text("result"),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    attempts: integer("attempts").notNull().default(0),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.product, t.eventId] })],
);

/** What Library last asked Admin for, and Admin's answer (0084): one row, the box's. */
export const suiteEventSubscription = pgTable("suite_event_subscription", {
  id: text("id").primaryKey().$type<"admin">(),
  asked: text("asked").array().notNull().default([]),
  askedAt: timestamp("asked_at", { withTimezone: true }),
  status: text("status").$type<"subscribed" | "not_offered" | "refused" | "no_origin" | "unreachable" | "unreadable">(),
  types: text("types").array(),
  enabled: boolean("enabled"),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
});

/** Since when each moment has been on in an organisation (0084): written when it goes on, removed when it goes off. */
export const brainMomentOn = pgTable(
  "brain_moment_on",
  {
    organisationId: text("organisation_id").notNull(),
    moment: text("moment").notNull(),
    onSince: timestamp("on_since", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.moment] })],
);

/** What a moment filed, one row per document, kept for good (0084): the page, its space and the agent that filed it. */
export const brainMomentFilings = pgTable(
  "brain_moment_filings",
  {
    organisationId: text("organisation_id").notNull(),
    moment: text("moment").notNull(),
    documentId: text("document_id").notNull(),
    pageId: text("page_id").notNull(),
    spaceId: text("space_id").notNull(),
    filedBy: text("filed_by").notNull(),
    filedAt: timestamp("filed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.moment, t.documentId] })],
);

/**
 * The newest stage change the deal-stage moment heard for each deal (H12, 0086), with what Fennec said of the deal when
 * the brain read it then: ids, a status and a time. An older change arriving later never replaces it. The overview page
 * reads which deals moved for a space from here, and reads each of them again from Fennec before it writes a line.
 */
export const brainDealMoves = pgTable(
  "brain_deal_moves",
  {
    organisationId: text("organisation_id").notNull(),
    dealId: text("deal_id").notNull(),
    companyId: text("company_id"),
    eventId: text("event_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    toStageId: text("to_stage_id").notNull(),
    status: text("status").notNull().$type<"open" | "won" | "lost">(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.dealId] })],
);
