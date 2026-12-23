import { sql } from "drizzle-orm";
import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { OutreachBouncePause, OutreachWindow } from "./outbound";

// Mirrors its migrations: change both together.

/** In the shape `@codefox/shared/jobs/outbox.ts` drives. */
export { jobOutbox } from "@codefox/shared/db/chassis-schema.ts";

export const instanceSettings = pgTable("instance_settings", {
  id: text("id").primaryKey().default("default"),
  /** While Admin is connected its workspace profile answers first. */
  orgName: text("org_name"),
  finishedStartTracks: text("finished_start_tracks").array().notNull().default(sql`'{}'::text[]`),
  startTracks: text("start_tracks").array().notNull().default(sql`'{}'::text[]`),
  operatorContact: text("operator_contact"),
  mailDailyLimit: integer("mail_daily_limit").notNull().default(2000),
  /** Apart from the campaigns' limit. */
  confirmationDailyLimit: integer("confirmation_daily_limit").notNull().default(300),
  /** In every marketing email's footer. */
  postalAddress: text("postal_address"),
  /** No campaign or journey email goes without the postal address. */
  refuseWithoutAddress: boolean("refuse_without_address").notNull().default(false),
  sendRatePerSecond: integer("send_rate_per_second").notNull().default(8),
  /** Basis points: 500 is 5%. */
  pauseBounceBp: integer("pause_bounce_bp").notNull().default(500),
  /** Basis points: 30 is 0.3%. */
  pauseComplaintBp: integer("pause_complaint_bp").notNull().default(30),
  softBouncesInRow: integer("soft_bounces_in_row").notNull().default(3),
  trackOpensClicks: boolean("track_opens_clicks").notNull().default(true),
  /** Null keeps them until deleted. */
  emailEventsKeepMonths: integer("email_events_keep_months"),
  /** Off, clicks are still counted. */
  countOpens: boolean("count_opens").notNull().default(true),
  formsConfirmDefault: boolean("forms_confirm_default").notNull().default(false),
  agentSendHold: boolean("agent_send_hold").notNull().default(true),
  /** Both null when off. */
  capEmails: integer("cap_emails"),
  capDays: integer("cap_days"),
  /** Journeys may only take people off topics. */
  journeysTopicsOffOnly: boolean("journeys_topics_off_only").notNull().default(false),
  outreachRampStart: integer("outreach_ramp_start").notNull().default(10),
  outreachRampStep: integer("outreach_ramp_step").notNull().default(5),
  outreachCeiling: integer("outreach_ceiling").notNull().default(40),
  outreachGapMinSeconds: integer("outreach_gap_min_seconds").notNull().default(240),
  outreachGapMaxSeconds: integer("outreach_gap_max_seconds").notNull().default(540),
  outreachWindow: jsonb("outreach_window").$type<OutreachWindow>().notNull(),
  outreachBouncePause: jsonb("outreach_bounce_pause").$type<OutreachBouncePause>().notNull(),
  /** Null: kept with the contact; else cleared after this many days. */
  outreachReplyKeepDays: integer("outreach_reply_keep_days"),
  outreachCompanyReply: text("outreach_company_reply").notNull().default("stop_others").$type<"stop_others" | "ask" | "nothing">(),
  outreachOneAtATime: boolean("outreach_one_at_a_time").notNull().default(true),
  /** The default list is the migration's; a tool may add words, never take one away. */
  outreachStopWords: text("outreach_stop_words").array().notNull(),
  outreachSourceWords: jsonb("outreach_source_words").$type<Record<string, string>>().notNull().default({}),
  outreachPrivacyUrl: text("outreach_privacy_url"),
  outreachAiSort: boolean("outreach_ai_sort").notNull().default(true),
  /** While support is talking to a person in Culpeo, their next outreach email waits. */
  outreachWaitForSupport: boolean("outreach_wait_for_support").notNull().default(true),
  outreachDealStages: text("outreach_deal_stages").array().notNull().default(sql`'{}'::text[]`),
  outreachExtraThrowaway: text("outreach_extra_throwaway").array().notNull().default(sql`'{}'::text[]`),
  /** Sealed: never in a tool's answer. */
  companiesHouseKeySealed: text("companies_house_key_sealed"),
  /** The watcher's User-Agent names the company's Growth address too. */
  watchNamesCompany: boolean("watch_names_company").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const homeChecks = pgTable("home_checks", {
  id: text("id").primaryKey(),
  startedAt: timestamp("started_at", { withTimezone: true }),
  askedAt: timestamp("asked_at", { withTimezone: true }),
  incompleteAt: timestamp("incomplete_at", { withTimezone: true }),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  result: text("result").$type<"answered" | "failed" | "no_link" | "no_template">(),
});
