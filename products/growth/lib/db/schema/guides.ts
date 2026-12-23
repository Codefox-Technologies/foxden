import { sql } from "drizzle-orm";
import { bigint, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import { contacts } from "./audience";
import { users } from "./auth";
import { formSignups, forms, type FormField } from "./forms";
import type { FormChangeAnswer } from "./pages";

// Mirrors the guides' migrations: change both together.

export type GuideDelivery = "email" | "both";
/**
 * with: requesting the guide joins its form's topics, confirmed by the emailed download's press; box: an unticked
 * box.
 */
export type GuideNewsletterAsk = "with" | "box";
export type GuideFileType = "pdf" | "epub" | "docx" | "xlsx" | "pptx";
export type GuideViaKind = "page" | "post" | "script" | "popup";
export interface GuideVia {
  kind: GuideViaKind;
  id?: string;
  /** The email's link uses it when it is a page or blog domain. */
  host: string;
}
export type GuideRequestState = "queued" | "mailed" | "not_mailable" | "failed" | "trap";
/** The address's do-not-mail entry, or a burst of requests held the guide's mail. */
export type GuideNotMailable = "bounced" | "complained" | "manual" | "fennec" | "held";

export const guides = pgTable(
  "guides",
  {
    id: text("id").primaryKey(),
    publicKey: text("public_key").notNull().unique("guides_public_key_key"),
    name: text("name").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    cover: text("cover").notNull().default(""),
    /** Never an attribute. */
    fields: jsonb("fields").$type<FormField[]>().notNull().default([]),
    buttonLabel: text("button_label").notNull().default("Send me the guide"),
    afterMessage: text("after_message").notNull().default(""),
    emailLine: text("email_line").notNull().default(""),
    formId: text("form_id").references(() => forms.id),
    delivery: text("delivery").notNull().default("email").$type<GuideDelivery>(),
    newsletterAsk: text("newsletter_ask").notNull().default("with").$type<GuideNewsletterAsk>(),
    fileId: text("file_id").references((): AnyPgColumn => guideFiles.id),
    captchaUntil: timestamp("captcha_until", { withTimezone: true }),
    mailHeldUntil: timestamp("mail_held_until", { withTimezone: true }),
    switchedOffAt: timestamp("switched_off_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("guides_list_idx").on(t.updatedAt.desc(), t.id.desc()), index("guides_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`)],
);

export const guideFiles = pgTable(
  "guide_files",
  {
    id: text("id").primaryKey(),
    guideId: text("guide_id")
      .notNull()
      .references((): AnyPgColumn => guides.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    objectKey: text("object_key").notNull(),
    name: text("name").notNull(),
    type: text("type").notNull().$type<GuideFileType>(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    uploadedBy: text("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    filedAt: timestamp("filed_at", { withTimezone: true }),
  },
  (t) => [unique("guide_files_number_key").on(t.guideId, t.number)],
);

export const guideChanges = pgTable(
  "guide_changes",
  {
    id: text("id").primaryKey(),
    guideId: text("guide_id")
      .notNull()
      .references(() => guides.id, { onDelete: "cascade" }),
    change: jsonb("change").$type<Record<string, unknown>>().notNull(),
    fields: text("fields").array().notNull(),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }).notNull().defaultNow(),
    askNote: text("ask_note"),
    answer: text("answer").$type<FormChangeAnswer>(),
    answeredBy: text("answered_by").references(() => users.id, { onDelete: "set null" }),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answerNote: text("answer_note"),
  },
  (t) => [uniqueIndex("guide_changes_open_key").on(t.guideId).where(sql`answered_at IS NULL`), index("guide_changes_waiting_idx").on(t.askedAt).where(sql`answered_at IS NULL`)],
);

/** No address of its own: it names the contact. */
export const guideRequests = pgTable(
  "guide_requests",
  {
    id: text("id").primaryKey(),
    guideId: text("guide_id")
      .notNull()
      .references(() => guides.id),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    fileId: text("file_id")
      .notNull()
      .references(() => guideFiles.id),
    via: jsonb("via").$type<GuideVia>().notNull(),
    signupId: text("signup_id").references(() => formSignups.id, { onDelete: "set null" }),
    /** Kept until the person downloads. */
    answers: jsonb("answers").$type<Record<string, string>>().notNull().default({}),
    state: text("state").notNull().default("queued").$type<GuideRequestState>(),
    notMailable: text("not_mailable").$type<GuideNotMailable>(),
    mailsSent: integer("mails_sent").notNull().default(0),
    lastMailedAt: timestamp("last_mailed_at", { withTimezone: true }),
    mailProblem: text("mail_problem"),
    downloads: integer("downloads").notNull().default(0),
    /** Five of its own, apart from the emailed link's fifty. */
    pageDownloads: integer("page_downloads").notNull().default(0),
    firstDownloadAt: timestamp("first_download_at", { withTimezone: true }),
    lastDownloadAt: timestamp("last_download_at", { withTimezone: true }),
    fennecToldAt: timestamp("fennec_told_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("guide_requests_guide_idx").on(t.guideId, t.createdAt.desc(), t.id.desc()),
    index("guide_requests_contact_idx").on(t.contactId, t.guideId, t.createdAt.desc()),
    index("guide_requests_fennec_idx").on(t.firstDownloadAt).where(sql`fennec_told_at IS NULL AND first_download_at IS NOT NULL`),
  ],
);
