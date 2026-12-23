import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, smallint, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import { contacts } from "./audience";

// Mirrors the forms' migrations: change both together.

export type FormTopicMode = "one" | "choose";
export type FormAfter = "message" | "redirect";
export type FormFieldKind = "first_name" | "last_name" | "company" | "attribute";
/**
 * `unknown`: only while Growth does not know the person's value; `from_signup`: from the person's Nth sign-up on this
 * form.
 */
export type FormFieldAsk = "always" | "unknown" | "from_signup";
/** `key` names the attribute, for `attribute`. */
export interface FormField {
  field: FormFieldKind;
  key?: string;
  label: string;
  required: boolean;
  /** Left out: `always`. */
  ask?: FormFieldAsk;
  /** 2 to 20. */
  fromSignup?: number;
  measures?: FormFieldMeasure;
}
export type FormFieldMeasure = "heard";
export interface AddressField {
  param: string;
  field: string;
}
export type SignupState = "pending" | "confirmed" | "expired";
/** A form never lifts these. */
export type SignupBlock = "bounced" | "complained" | "manual" | "fennec";
/** What a sign-up keeps as its proof. Never in a tool's answer or a list. */
export interface SignupEvidence {
  form_id: string;
  form_name: string;
  wording: string;
  at: string;
  /**
   * hosted (the page), embed (the page in a site's frame), site (the company's own form posting here), page (a web
   * page's form block), pampas (a Pampas response, sent on), post (a blog post's block), script and popup (the
   * company's own site, through its script).
   */
  page: "hosted" | "embed" | "site" | "page" | "pampas" | "post" | "script" | "popup";
  /** A script or pop-up sign-up's website. */
  host?: string;
  /** The outside record it came from (a Pampas response). */
  external_ref?: string;
  /** Cleared when an unconfirmed sign-up expires. */
  ip?: string | null;
  user_agent?: string | null;
  /**
   * `email_link`: a person a link in Growth's own email named, typing that same address, already on every topic the
   * form names: recorded at once because the link proved the address.
   */
  confirmation: "email" | "off" | "email_link";
  agreed_by?: "tick" | "button";
  /** Why a form without confirmation still asked for it. */
  confirm_because?: string;
  confirmed_at?: string;
  /** A single opt-in sign-up proven later: when, and by what. */
  proven_at?: string;
  proven_by?: "email_click" | "confirm_link";
  /** By parameter: the value and the field it fills. */
  params?: Record<string, { value: string; field: string }>;
}

export const forms = pgTable(
  "forms",
  {
    id: text("id").primaryKey(),
    publicKey: text("public_key").notNull().unique("forms_public_key_key"),
    name: text("name").notNull(),
    title: text("title").notNull(),
    intro: text("intro").notNull().default(""),
    buttonLabel: text("button_label").notNull().default("Sign up"),
    topicMode: text("topic_mode").notNull().default("one").$type<FormTopicMode>(),
    topicIds: text("topic_ids").array().notNull().default(sql`'{}'::text[]`),
    fields: jsonb("fields").$type<FormField[]>().notNull().default([]),
    consentWording: text("consent_wording").notNull(),
    /** Double opt-in. */
    confirm: boolean("confirm").notNull().default(false),
    afterKind: text("after_kind").notNull().default("message").$type<FormAfter>(),
    afterMessage: text("after_message").notNull().default(""),
    afterUrl: text("after_url"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    allowedOrigins: text("allowed_origins").array().notNull().default(sql`'{}'::text[]`),
    captchaUntil: timestamp("captcha_until", { withTimezone: true }),
    /** A burst with no captcha keys: confirmation emails wait until then. */
    mailHeldUntil: timestamp("mail_held_until", { withTimezone: true }),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => users.id, { onDelete: "set null" }),
    archivedBy: text("archived_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** `pampas`: a Pampas form delivers to it, and it has no page of its own. */
    kind: text("kind").notNull().default("growth").$type<FormKind>(),
    /** `address` and `editAddress` are there for a form of kind growth only. */
    pampasForm: jsonb("pampas_form").$type<FormPampasRef>(),
    pampasLastAt: timestamp("pampas_last_at", { withTimezone: true }),
    switchedOffAt: timestamp("switched_off_at", { withTimezone: true }),
    askedBy: text("asked_by").references(() => users.id, { onDelete: "set null" }),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    askNote: text("ask_note"),
    /** A tick never ticked for anyone. */
    asksAds: boolean("asks_ads").notNull().default(false),
    /** Without it, pressing the button is the yes. */
    askTick: boolean("ask_tick").notNull().default(false),
    /** 1 to 5; null: every field. */
    newAtOnce: smallint("new_at_once"),
    /** At most 5. */
    addressFields: jsonb("address_fields").$type<AddressField[]>().notNull().default([]),
    /** At most 10. */
    signupDestinationIds: text("signup_destination_ids").array().notNull().default(sql`'{}'::text[]`),
    /** Those posts leave out who signed up. */
    leaveOutPeople: boolean("leave_out_people").notNull().default(false),
    /** A digest, so a change in where it is shown is sent once. */
    pampasOriginsSent: text("pampas_origins_sent"),
  },
  (t) => [index("forms_list_idx").on(t.updatedAt.desc(), t.id.desc()), index("forms_waiting_idx").on(t.askedAt).where(sql`asked_at IS NOT NULL`)],
);

export type FormKind = "growth" | "pampas";

export interface FormPampasRef {
  key: string;
  title: string;
  version: number;
  address?: string;
  editAddress?: string;
}

export type ShowingPlace = "hosted" | "embed" | "page" | "post" | "script" | "popup";

/** Held a day and swept two days after. Holds no answer and no address typed by anyone. */
export const formShowings = pgTable(
  "form_showings",
  {
    id: text("id").primaryKey(),
    formId: text("form_id")
      .notNull()
      .references(() => forms.id, { onDelete: "cascade" }),
    place: text("place").notNull().$type<ShowingPlace>(),
    pageId: text("page_id"),
    postId: text("post_id"),
    siteId: text("site_id"),
    blockId: text("block_id"),
    host: text("host"),
    referral: text("referral"),
    visitorId: text("visitor_id"),
    gpc: boolean("gpc").notNull().default(false),
    extras: jsonb("extras").$type<Record<string, string>>().notNull().default({}),
    contactId: text("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("form_showings_expiry_idx").on(t.expiresAt), index("form_showings_contact_idx").on(t.contactId).where(sql`contact_id IS NOT NULL`)],
);

export const formSignups = pgTable(
  "form_signups",
  {
    id: text("id").primaryKey(),
    formId: text("form_id")
      .notNull()
      .references(() => forms.id),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    state: text("state").notNull().$type<SignupState>(),
    topicIds: text("topic_ids").array().notNull(),
    answers: jsonb("answers").$type<Record<string, string>>().notNull().default({}),
    tokenDigest: text("token_digest"),
    evidence: jsonb("evidence").$type<SignupEvidence>().notNull().default({} as SignupEvidence),
    notMailable: text("not_mailable").$type<SignupBlock>(),
    mailsSent: integer("mails_sent").notNull().default(0),
    lastMailedAt: timestamp("last_mailed_at", { withTimezone: true }),
    mailProblem: text("mail_problem"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
    /** Their confirming click, or a click in an email of Growth's own. */
    provenAt: timestamp("proven_at", { withTimezone: true }),
    /** Null once proven or lapsed. */
    proofUntil: timestamp("proof_until", { withTimezone: true }),
    /** Its answers and tags wait for that proof: the contact was already here. */
    fillWaits: boolean("fill_waits").notNull().default(false),
  },
  (t) => [
    uniqueIndex("form_signups_pending_key").on(t.formId, t.contactId).where(sql`state = 'pending'`),
    index("form_signups_form_idx").on(t.formId, t.createdAt.desc(), t.id.desc()),
    index("form_signups_contact_idx").on(t.contactId),
    index("form_signups_expiry_idx").on(t.expiresAt).where(sql`state = 'pending'`),
    index("form_signups_created_idx").on(t.createdAt),
    index("form_signups_proof_idx").on(t.contactId).where(sql`proof_until IS NOT NULL`),
    // One Pampas response, one sign-up.
    uniqueIndex("form_signups_external_key").on(t.formId, sql`(evidence->>'external_ref')`).where(sql`evidence ? 'external_ref'`),
  ],
);
