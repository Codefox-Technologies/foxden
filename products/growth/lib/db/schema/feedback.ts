import { sql } from "drizzle-orm";
import { type AnyPgColumn, bigint, boolean, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { contacts, segments } from "./audience";
import { campaigns } from "./campaigns";
import { forms, formSignups } from "./forms";
import { sites } from "./sites";

// Mirrors the feedback migrations: change both together.

/** An email asks only these. */
export type ScoreKind = "recommend" | "rating";
/** `pampas`: the questions and answers are Pampas's. */
export type SurveyKind = ScoreKind | "choice" | "words" | "pampas";
export type Band = "low" | "middle" | "high";

/** Its id stays while its words change: an answer names the id. */
export interface SurveyChoice {
  id: string;
  label: string;
}
/** By band for a score, by option id for a choice; a blank is never kept. */
export type ByAnswer = Partial<Record<string, string>>;
export type SurveyStarter = "product_fit" | "heard" | "stopped" | "helpful" | "ease" | "satisfaction";

export interface PampasFormRef {
  key: string;
  title: string;
  version: number;
}
export interface PampasQuestion {
  key: string;
  type: string;
  label: string;
  options?: Array<{ id: string; label: string }>;
  scale?: { min: number; max: number };
}

export const surveys = pgTable(
  "surveys",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    kind: text("kind").notNull().$type<SurveyKind>(),
    question: text("question").notNull(),
    lowLabel: text("low_label").notNull(),
    highLabel: text("high_label").notNull(),
    scaleMin: integer("scale_min").notNull(),
    scaleMax: integer("scale_max").notNull(),
    lowUpTo: integer("low_up_to").notNull(),
    highFrom: integer("high_from").notNull(),
    followUp: text("follow_up").notNull().default(""),
    thanks: text("thanks").notNull(),
    openDays: integer("open_days").notNull().default(30),
    minAnswers: integer("min_answers").notNull().default(30),
    followupUserId: text("followup_user_id").references(() => users.id, { onDelete: "set null" }),
    askQuote: boolean("ask_quote").notNull().default(false),
    /** Empty is `quoteAgreementDefault` (lib/feedback/words.ts). */
    quoteAgreement: text("quote_agreement").notNull().default(""),
    /** Null: to every score alike. */
    quoteFromScore: integer("quote_from_score"),
    /** The thank-you page asks every answerer alike. */
    reviewSiteId: text("review_site_id").references((): AnyPgColumn => reviewSites.id, { onDelete: "set null" }),
    choices: jsonb("choices").$type<SurveyChoice[]>().notNull().default(sql`'[]'::jsonb`),
    multiple: boolean("multiple").notNull().default(false),
    /** Empty offers none. */
    otherLabel: text("other_label").notNull().default(""),
    followUpBy: jsonb("follow_up_by").$type<ByAnswer>().notNull().default(sql`'{}'::jsonb`),
    /** Words only, never a link: the review button is everyone's or no one's. */
    thanksBy: jsonb("thanks_by").$type<ByAnswer>().notNull().default(sql`'{}'::jsonb`),
    starter: text("starter").$type<SurveyStarter>(),
    lowScoreDestinationIds: text("low_score_destination_ids").array().notNull().default(sql`'{}'::text[]`),
    /** Those posts leave out who answered and what they wrote. */
    leaveOutPeople: boolean("leave_out_people").notNull().default(false),
    /** Minted the first time it is turned on, and kept. */
    linkKey: text("link_key").unique("surveys_link_key_key"),
    linkOnAt: timestamp("link_on_at", { withTimezone: true }),
    linkOnBy: text("link_on_by").references(() => users.id, { onDelete: "set null" }),
    /** With the fingerprint it was made against. */
    linkAskedBy: text("link_asked_by").references(() => users.id, { onDelete: "set null" }),
    linkAskedAt: timestamp("link_asked_at", { withTimezone: true }),
    linkAskNote: text("link_ask_note"),
    linkAskFingerprint: text("link_ask_fingerprint"),
    pampasForm: jsonb("pampas_form").$type<PampasFormRef | null>(),
    pampasAddress: text("pampas_address"),
    pampasQuestions: jsonb("pampas_questions").$type<PampasQuestion[]>().notNull().default(sql`'[]'::jsonb`),
    /** `{ <question key>: <attribute key> }`. */
    pampasQuestionFields: jsonb("pampas_question_fields").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    pampasLastAt: timestamp("pampas_last_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [index("surveys_list_idx").on(t.updatedAt.desc(), t.id.desc())],
);

export const surveyAnswers = pgTable(
  "survey_answers",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    band: text("band").notNull().$type<Band>(),
    comment: text("comment").notNull().default(""),
    latest: boolean("latest").notNull().default(true),
    firstAnsweredAt: timestamp("first_answered_at", { withTimezone: true }).notNull(),
    answeredAt: timestamp("answered_at", { withTimezone: true }).notNull(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    handledBy: text("handled_by").references(() => users.id, { onDelete: "set null" }),
    handledNote: text("handled_note"),
    fennecToldAt: timestamp("fennec_told_at", { withTimezone: true }),
    /** Fennec refused it for good: never sent again. */
    fennecSetAsideAt: timestamp("fennec_set_aside_at", { withTimezone: true }),
    /** Left out of every figure. */
    setAsideAt: timestamp("set_aside_at", { withTimezone: true }),
    setAsideBy: text("set_aside_by").references(() => users.id, { onDelete: "set null" }),
    setAsideReason: text("set_aside_reason"),
  },
  (t) => [
    unique("survey_answers_one_key").on(t.surveyId, t.campaignId, t.contactId),
    index("survey_answers_survey_idx").on(t.surveyId, t.answeredAt.desc(), t.id.desc()),
    index("survey_answers_latest_idx").on(t.surveyId, t.contactId).where(sql`latest`),
    index("survey_answers_contact_idx").on(t.contactId),
    index("survey_answers_campaign_idx").on(t.campaignId),
    index("survey_answers_answered_at_idx").on(t.answeredAt),
    index("survey_answers_followup_idx").on(t.surveyId, t.answeredAt).where(sql`band = 'low' AND handled_at IS NULL`),
    index("survey_answers_fennec_idx").on(t.answeredAt).where(sql`fennec_told_at IS NULL`),
  ],
);

export type SiteKind = "google" | "trustpilot" | "g2" | "other" | "own_page";

export const reviewSites = pgTable(
  "review_sites",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().$type<SiteKind>(),
    name: text("name").notNull(),
    url: text("url"),
    buttonLabel: text("button_label").notNull(),
    prompt: text("prompt"),
    agreement: text("agreement"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("review_sites_one_own_page").on(t.kind).where(sql`kind = 'own_page' AND removed_at IS NULL`)],
);

export type TestimonialSource = "review_page" | "survey" | "added" | "call" | "meeting";
export type TestimonialState = "waiting" | "agreed" | "withdrawn";
export type NameAs = "full" | "initial" | "none";

/**
 * A testimonial's evidence is a history, appended and never rewritten: the newest agreement and the newest withdrawal
 * say the state. A click keeps the sentence exactly as they saw it and the request's address and browser string.
 * Shown in full only to a manager; a tool answers wording and time.
 */
export interface ClickAgreement {
  kind: "click";
  wording: string;
  text: string;
  shown_as: string;
  detail: string;
  at: string;
  page: "review_page" | "survey" | "agreement_link";
  ip: string | null;
  user_agent: string | null;
  staff_cookie?: boolean;
}
export interface SignedAgreement {
  kind: "signed";
  via: "corsac";
  document_id: string;
  template_id: string;
  wording: string;
  signer_name: string;
  signer_email: string;
  text: string;
  shown_as: string;
  detail: string;
  at: string;
  typed_by?: string;
}
/** Never an agent's; refused while "Customer quotes need a signed release" is on. */
export interface PersonAgreement {
  kind: "person";
  by: string;
  by_name: string;
  wording: string;
  text: string;
  shown_as: string;
  detail: string;
  at: string;
}
export type TestimonialAgreement = ClickAgreement | SignedAgreement | PersonAgreement;

export interface TestimonialWithdrawal {
  kind: "withdrawal";
  at: string;
  via: "page" | "member";
  by?: string;
  note?: string;
  ip?: string | null;
  user_agent?: string | null;
}

export type TestimonialEvidence = TestimonialAgreement | TestimonialWithdrawal;

export const testimonials = pgTable(
  "testimonials",
  {
    id: text("id").primaryKey(),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    source: text("source").notNull().$type<TestimonialSource>(),
    campaignId: text("campaign_id").references(() => campaigns.id),
    surveyAnswerId: text("survey_answer_id").references(() => surveyAnswers.id, { onDelete: "set null" }),
    surveyWebAnswerId: text("survey_web_answer_id").references((): AnyPgColumn => surveyWebAnswers.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    wordsKey: text("words_key").notNull(),
    authorName: text("author_name").notNull(),
    shownAs: text("shown_as").notNull().default(""),
    authorDetail: text("author_detail").notNull().default(""),
    nameAs: text("name_as").notNull().default("full").$type<NameAs>(),
    state: text("state").notNull().$type<TestimonialState>(),
    featured: boolean("featured").notNull().default(false),
    evidence: jsonb("evidence").$type<TestimonialEvidence[]>().notNull().default(sql`'[]'::jsonb`),
    materialId: text("material_id"),
    materialTitle: text("material_title"),
    materialAt: timestamp("material_at", { withTimezone: true }),
    lineT: integer("line_t"),
    speakerEmail: text("speaker_email"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    agreedAt: timestamp("agreed_at", { withTimezone: true }),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("testimonials_one_per_request").on(t.contactId, t.campaignId).where(sql`source = 'review_page'`),
    uniqueIndex("testimonials_one_per_answer").on(t.surveyAnswerId).where(sql`survey_answer_id IS NOT NULL`),
    uniqueIndex("testimonials_one_per_web_answer").on(t.surveyWebAnswerId).where(sql`survey_web_answer_id IS NOT NULL`),
    index("testimonials_list_idx").on(t.state, t.updatedAt.desc(), t.id.desc()),
    index("testimonials_contact_idx").on(t.contactId),
  ],
);

export const referralPrograms = pgTable("referral_programs", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  formId: text("form_id")
    .notNull()
    .references(() => forms.id),
  referrerReward: text("referrer_reward").notNull(),
  friendOffer: text("friend_offer").notNull().default(""),
  recordFriendReward: boolean("record_friend_reward").notNull().default(false),
  maxRewards: integer("max_rewards"),
  holdAfter: integer("hold_after"),
  shareOnly: boolean("share_only").notNull().default(false),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});

/**
 * One per friend's mailbox per programme, ever. The address is kept only until the email went (or was skipped);
 * `friend_key` (a digest of the mailbox) stays, so the same friend is never invited twice.
 */
export const referralInvites = pgTable(
  "referral_invites",
  {
    id: text("id").primaryKey(),
    programId: text("program_id")
      .notNull()
      .references(() => referralPrograms.id),
    /** Null once the referrer was erased; the row stays, so the friend is still never invited twice. */
    referrerId: text("referrer_id").references(() => contacts.id, { onDelete: "set null" }),
    friendKey: text("friend_key").notNull(),
    email: text("email"),
    state: text("state").notNull().default("queued").$type<"queued" | "sent" | "skipped" | "problem">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [unique("referral_invites_once").on(t.programId, t.friendKey), index("referral_invites_referrer_idx").on(t.referrerId, t.createdAt)],
);

/** The friend key of each person erased: no referrer invites them again. */
export const referralInviteNever = pgTable("referral_invite_never", {
  friendKey: text("friend_key").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ReferralState = "pending" | "counted" | "not_counted" | "held";
export type ReferralReason = "self" | "known" | "cap" | "closed" | "burst" | "judged";
export type RewardState = "owed" | "given" | "withheld";

/** Appended, never rewritten, so no person's note is overwritten by another's. */
export interface ReferralNote {
  who: "decision" | "referrer" | "friend";
  state?: RewardState | "counted" | "not_counted";
  note: string;
  by: string | null;
  at: string;
}

export const referrals = pgTable(
  "referrals",
  {
    id: text("id").primaryKey(),
    programId: text("program_id")
      .notNull()
      .references(() => referralPrograms.id),
    referrerId: text("referrer_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    friendId: text("friend_id").references(() => contacts.id, { onDelete: "set null" }),
    signupId: text("signup_id")
      .unique()
      .references(() => formSignups.id, { onDelete: "set null" }),
    known: boolean("known").notNull(),
    state: text("state").notNull().$type<ReferralState>(),
    reason: text("reason").$type<ReferralReason>(),
    reward: text("reward").$type<RewardState>(),
    rewardWords: text("reward_words"),
    friendReward: text("friend_reward").$type<RewardState>(),
    friendRewardWords: text("friend_reward_words"),
    rewardBy: text("reward_by").references(() => users.id, { onDelete: "set null" }),
    rewardAt: timestamp("reward_at", { withTimezone: true }),
    friendRewardBy: text("friend_reward_by").references(() => users.id, { onDelete: "set null" }),
    friendRewardAt: timestamp("friend_reward_at", { withTimezone: true }),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    notes: jsonb("notes").$type<ReferralNote[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    countedAt: timestamp("counted_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("referrals_program_idx").on(t.programId, t.createdAt.desc(), t.id.desc()),
    index("referrals_referrer_idx").on(t.referrerId, t.programId, t.state, t.countedAt),
    index("referrals_owed_idx").on(t.countedAt).where(sql`reward = 'owed' OR friend_reward = 'owed'`),
    index("referrals_held_idx").on(t.createdAt).where(sql`state = 'held'`),
  ],
);

/** The gating check treats an audience that uses one as chosen by answers. */
export const answerMarks = pgTable(
  "answer_marks",
  {
    kind: text("kind").notNull().$type<"tag" | "topic">(),
    /** The tag as written, or the topic's id. */
    key: text("key").notNull(),
    segmentId: text("segment_id").references(() => segments.id, { onDelete: "set null" }),
    madeBy: text("made_by").references(() => users.id, { onDelete: "set null" }),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.key] })],
);

export type SiteSurveyAgain = "visit" | "days" | "answered";
export type SiteSurveyWho = "everyone" | "known" | "unknown" | "segment";

export const siteSurveys = pgTable(
  "site_surveys",
  {
    id: text("id").primaryKey(),
    publicKey: text("public_key").notNull().unique("site_surveys_public_key_key"),
    siteId: text("site_id")
      .notNull()
      .references(() => sites.id, { onDelete: "cascade" }),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id),
    /** Read as `SiteSurveyRules` (lib/feedback/site-rules.ts). */
    rules: jsonb("rules").$type<Record<string, unknown>>().notNull(),
    share: smallint("share").notNull().default(100),
    again: text("again").notNull().default("visit").$type<SiteSurveyAgain>(),
    againDays: smallint("again_days"),
    who: text("who").notNull().default("everyone").$type<SiteSurveyWho>(),
    segmentId: text("segment_id").references(() => segments.id, { onDelete: "set null" }),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    stopAfter: integer("stop_after"),
    position: integer("position").notNull().default(0),
    onAt: timestamp("on_at", { withTimezone: true }),
    onBy: text("on_by").references(() => users.id, { onDelete: "set null" }),
    onFingerprint: text("on_fingerprint"),
    stoppedReason: text("stopped_reason").$type<"count" | "ended">(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    askFingerprint: text("ask_fingerprint"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("site_surveys_one").on(t.siteId, t.surveyId).where(sql`archived_at IS NULL`),
    index("site_surveys_site_idx").on(t.siteId, t.position, t.createdAt).where(sql`archived_at IS NULL`),
    index("site_surveys_survey_idx").on(t.surveyId).where(sql`archived_at IS NULL`),
    index("site_surveys_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`),
  ],
);

export type SurveyHeldChangeState = "waiting" | "released" | "sent_back" | "stale";

export const surveyHeldChanges = pgTable(
  "survey_held_changes",
  {
    id: text("id").primaryKey(),
    target: text("target").notNull().$type<"site_survey" | "survey">(),
    siteSurveyId: text("site_survey_id").references(() => siteSurveys.id, { onDelete: "cascade" }),
    surveyId: text("survey_id").references(() => surveys.id, { onDelete: "cascade" }),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    fields: text("fields").array().notNull(),
    afterFingerprint: text("after_fingerprint").notNull(),
    state: text("state").notNull().default("waiting").$type<SurveyHeldChangeState>(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    note: text("note"),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    reason: text("reason"),
  },
  (t) => [
    uniqueIndex("survey_held_changes_one_site_survey").on(t.siteSurveyId).where(sql`state = 'waiting' AND target = 'site_survey'`),
    uniqueIndex("survey_held_changes_one_survey").on(t.surveyId).where(sql`state = 'waiting' AND target = 'survey'`),
    index("survey_held_changes_waiting_idx").on(t.askedAt).where(sql`state = 'waiting'`),
    index("survey_held_changes_decided_idx").on(t.decidedAt).where(sql`state <> 'waiting'`),
  ],
);

export type WebAnswerVia = "site" | "link";
export type Device = "phone" | "tablet" | "computer";

export const surveyWebAnswers = pgTable(
  "survey_web_answers",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id),
    siteSurveyId: text("site_survey_id").references(() => siteSurveys.id, { onDelete: "set null" }),
    via: text("via").notNull().$type<WebAnswerVia>(),
    score: integer("score"),
    band: text("band").$type<Band>(),
    choices: text("choices").array().notNull().default(sql`'{}'::text[]`),
    otherWords: text("other_words").notNull().default(""),
    comment: text("comment").notNull().default(""),
    /** Cleaned (no query, tokens and addresses `:id`); a link's answer has none. */
    path: text("path"),
    device: text("device").$type<Device>(),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    joinedHow: text("joined_how").$type<"remembered" | "email_link">(),
    answeredAt: timestamp("answered_at", { withTimezone: true }).notNull(),
    wordsAt: timestamp("words_at", { withTimezone: true }),
    setAsideAt: timestamp("set_aside_at", { withTimezone: true }),
    setAsideBy: text("set_aside_by").references(() => users.id, { onDelete: "set null" }),
    setAsideReason: text("set_aside_reason"),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    handledBy: text("handled_by").references(() => users.id, { onDelete: "set null" }),
    handledNote: text("handled_note"),
    fennecToldAt: timestamp("fennec_told_at", { withTimezone: true }),
  },
  (t) => [
    index("survey_web_answers_survey_idx").on(t.surveyId, t.answeredAt.desc(), t.id.desc()),
    index("survey_web_answers_site_survey_idx").on(t.siteSurveyId, t.answeredAt),
    index("survey_web_answers_contact_idx").on(t.contactId).where(sql`contact_id IS NOT NULL`),
    index("survey_web_answers_followup_idx").on(t.surveyId, t.answeredAt).where(sql`band = 'low' AND handled_at IS NULL AND contact_id IS NOT NULL`),
    index("survey_web_answers_fennec_idx").on(t.answeredAt).where(sql`fennec_told_at IS NULL AND contact_id IS NOT NULL`),
  ],
);

/** A random key a click on Growth's own email adds to the address as `gk`: good for a day on the company's site. */
export const knownHandles = pgTable(
  "known_handles",
  {
    handle: text("handle").primaryKey(),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    linkId: text("link_id"),
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    journeyId: text("journey_id"),
    madeAt: timestamp("made_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [index("known_handles_made_idx").on(t.madeAt), index("known_handles_contact_idx").on(t.contactId)],
);

export type PampasAnswerValue = string | number | boolean | string[] | null;
export type PampasNotJoined = "typed_address" | "no_address" | "link_other_address" | "no_contact" | "stale_link" | "contact_gone";

/** Once per response. */
export const pampasSurveyAnswers = pgTable(
  "pampas_survey_answers",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id),
    responseId: text("response_id").notNull(),
    pampasVersion: integer("pampas_version").notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    answers: jsonb("answers").$type<Array<{ key: string; value: PampasAnswerValue }>>().notNull(),
    /** Null without a scale question, and for every older answer. */
    score: integer("score"),
    band: text("band").$type<Band>(),
    via: text("via").notNull().default("other").$type<"email" | "site" | "link" | "other">(),
    siteSurveyId: text("site_survey_id").references(() => siteSurveys.id, { onDelete: "set null" }),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    joinedHow: text("joined_how").$type<"email_link" | "remembered" | "proven_address" | "by_person">(),
    notJoined: text("not_joined").$type<PampasNotJoined>(),
    joinedBy: text("joined_by").references(() => users.id, { onDelete: "set null" }),
    setAsideAt: timestamp("set_aside_at", { withTimezone: true }),
    setAsideBy: text("set_aside_by").references(() => users.id, { onDelete: "set null" }),
    setAsideReason: text("set_aside_reason"),
  },
  (t) => [
    unique("pampas_survey_answers_one_per_response").on(t.surveyId, t.responseId),
    index("pampas_survey_answers_survey_idx").on(t.surveyId, t.submittedAt.desc(), t.id.desc()),
    index("pampas_survey_answers_contact_idx").on(t.contactId, t.surveyId, t.submittedAt.desc()).where(sql`contact_id IS NOT NULL`),
  ],
);

/** Growth's own count and the answers it names (ids), never words the model wrote as a quote. */
export interface SummaryTheme {
  title: string;
  line: string;
  count: number;
  answerIds: string[];
}

/** One row per ask, billed once. */
export const surveySummaries = pgTable(
  "survey_summaries",
  {
    id: text("id").primaryKey(),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    questionKey: text("question_key"),
    filters: jsonb("filters").$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    state: text("state").notNull().$type<"asked" | "done" | "failed">(),
    answerCount: integer("answer_count").notNull().default(0),
    themes: jsonb("themes").$type<SummaryTheme[] | null>(),
    overall: text("overall"),
    cut: boolean("cut").notNull().default(false),
    failure: text("failure"),
    requestId: text("request_id").notNull(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    doneAt: timestamp("done_at", { withTimezone: true }),
    costMicro: bigint("cost_micro", { mode: "number" }),
  },
  (t) => [unique("survey_summaries_one_per_ask").on(t.askedBy, t.requestId), index("survey_summaries_survey_idx").on(t.surveyId, t.askedAt.desc())],
);
