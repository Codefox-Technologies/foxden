import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { forms } from "./forms";
import { responses } from "./responses";

export const recipients = pgTable("recipients", {
  id: text("id").primaryKey(),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  email: text("email"), // nulled by hard delete (§10); NOT NULL enforced at create in the app
  name: text("name"),
  tokenHash: text("token_hash").notNull().unique(),
  authMode: text("auth_mode").notNull().default("link"), // 'link' | 'otp'
  singleUse: boolean("single_use").notNull().default(false),
  prefill: jsonb("prefill").$type<Record<string, string>>().notNull().default({}),
  status: text("status").notNull().default("created"), // created|sent|opened|started|submitted|expired
  reminderCount: integer("reminder_count").notNull().default(0),
  lastRemindedAt: timestamp("last_reminded_at", { withTimezone: true }),
  remindersStopped: boolean("reminders_stopped").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }), // soft delete (0022): the row stays so responses keep their sender
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("recipients_form_idx").on(t.formId, t.status)]);

export const respondentSessions = pgTable("respondent_sessions", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  recipientId: text("recipient_id").notNull().references(() => recipients.id, { onDelete: "cascade" }),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  responseId: text("response_id").references(() => responses.id, { onDelete: "set null" }),
  verifiedEmail: text("verified_email").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => [index("respondent_sessions_expiry_idx").on(t.expiresAt)]);

export const otpChallenges = pgTable("otp_challenges", {
  id: text("id").primaryKey(),
  recipientId: text("recipient_id").notNull().references(() => recipients.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attemptCount: integer("attempt_count").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (t) => [index("otp_challenges_recipient_idx").on(t.recipientId, t.issuedAt)]);

export type Recipient = typeof recipients.$inferSelect;
export type RespondentSession = typeof respondentSessions.$inferSelect;
export type OtpChallenge = typeof otpChallenges.$inferSelect;
