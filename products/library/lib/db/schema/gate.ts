import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * The gate (design §11.4, 0025_gate): a room's ordered steps, what people did at the
 * built-in ones (acceptances, verifications, answers, approvals), and the states and events of a source
 * outside Library. Mirrors 0025's columns (lib/db/schema.int.test.ts holds the two together); its
 * constraints live there only.
 */

/** Whom a step opens the room for once it is done: every invitee, or only the person who did it. */
export type OpensFor = "everyone" | "each_person";

export const gateSteps = pgTable("gate_steps", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  position: integer("position").notNull(),
  kind: text("kind").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  opensFor: text("opens_for").notNull().$type<OpensFor>(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: text("removed_by"),
});

export const gateAcceptances = pgTable("gate_acceptances", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  stepId: text("step_id").notNull(),
  inviteeId: text("invitee_id").notNull(),
  pageId: text("page_id"),
  versionId: text("version_id"),
  version: integer("version").notNull(),
  textSha256: text("text_sha256").notNull(),
  statement: text("statement").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  emailVerified: boolean("email_verified").notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
});

export const gateVerifications = pgTable("gate_verifications", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  stepId: text("step_id").notNull(),
  inviteeId: text("invitee_id").notNull(),
  email: text("email").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One question as it was asked, and what was answered. */
export interface GivenAnswer {
  id: string;
  label: string;
  value: string;
}

export const gateAnswers = pgTable("gate_answers", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  stepId: text("step_id").notNull(),
  inviteeId: text("invitee_id").notNull(),
  answers: jsonb("answers").$type<GivenAnswer[]>().notNull(),
  answeredAt: timestamp("answered_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ApprovalDecision = "approved" | "declined";

export const gateApprovals = pgTable("gate_approvals", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  stepId: text("step_id").notNull(),
  inviteeId: text("invitee_id").notNull(),
  approverId: text("approver_id").notNull(),
  note: text("note"),
  askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
  decision: text("decision").$type<ApprovalDecision>(),
  decidedBy: text("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
});

export const gateStates = pgTable("gate_states", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  stepId: text("step_id").notNull(),
  inviteeId: text("invitee_id"),
  done: boolean("done").notNull().default(false),
  why: text("why"),
  sourceRef: text("source_ref"),
  sourceAt: timestamp("source_at", { withTimezone: true }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }),
  failures: integer("failures").notNull().default(0),
  lastError: text("last_error"),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const gateEvents = pgTable("gate_events", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  roomId: text("room_id").notNull(),
  stepId: text("step_id").notNull(),
  inviteeId: text("invitee_id"),
  source: text("source").notNull(),
  sourceId: text("source_id").notNull(),
  done: boolean("done").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  applied: boolean("applied").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>(),
});
