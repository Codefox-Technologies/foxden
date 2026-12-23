import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { DomainCheck } from "@/lib/mail/dns";
import { users } from "./auth";
import { sendingDomains } from "./sending";

// Mirrors the delivery migrations: change both together.

export type MailServiceKind = "suite" | "ses" | "postmark" | "smtp";
/** Null is out of use. */
export type MailServiceUse = "main" | "fallback";
export type MailServiceReports = "own" | "ses" | "postmark" | "sendgrid" | "mailbox" | "none";
export type MailServiceState = "unchecked" | "ready" | "resting" | "refused" | "unreadable";
/** `reputation` is why a provider stopped one: it never fails over. */
export type RestCause = "key" | "capacity" | "outage" | "setup" | "reputation";

/** Nothing secret. */
export interface MailServiceSettings {
  region?: string;
  configuration_set?: string;
  stream?: string;
  /** As its check read it: `Postmark` or `Custom`. */
  unsubscribe?: string;
  host?: string;
  port?: number;
  security?: "tls" | "starttls";
  user?: string;
}

/** The reports' trust anchors, set on the screen only. */
export interface MailReportsSettings {
  topic_arn?: string;
  confirmed_at?: string;
  public_key?: string;
  user?: string;
  configuration_set?: string;
  stream?: string;
  /** The return path of every message it carries. */
  mailbox_address?: string;
  subscription_seen_at?: string;
}

export const mailServices = pgTable(
  "mail_services",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().$type<MailServiceKind>(),
    name: text("name").notNull(),
    use: text("use").$type<MailServiceUse>(),
    settings: jsonb("settings").notNull().default({}).$type<MailServiceSettings>(),
    secretBox: text("secret_box"),
    reports: text("reports").notNull().default("own").$type<MailServiceReports>(),
    reportsSettings: jsonb("reports_settings").notNull().default({}).$type<MailReportsSettings>(),
    reportsBox: text("reports_box"),
    state: text("state").notNull().default("unchecked").$type<MailServiceState>(),
    stateWords: text("state_words"),
    restCause: text("rest_cause").$type<RestCause>(),
    restingUntil: timestamp("resting_until", { withTimezone: true }),
    failuresInRow: integer("failures_in_row").notNull().default(0),
    maxRate: integer("max_rate"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    lastCheck: jsonb("last_check").$type<Record<string, unknown>>(),
    lastReportAt: timestamp("last_report_at", { withTimezone: true }),
    practice: boolean("practice").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("mail_services_use_key").on(t.use).where(sql`use IS NOT NULL AND archived_at IS NULL`),
    uniqueIndex("mail_services_one_suite_key").on(t.kind).where(sql`kind = 'suite'`),
  ],
);

/** Made by the migration and never removed. */
export const SUITE_SERVICE_ID = "msv_suite";

export const domainServiceChecks = pgTable(
  "domain_service_checks",
  {
    domainId: text("domain_id")
      .notNull()
      .references(() => sendingDomains.id),
    serviceId: text("service_id")
      .notNull()
      .references(() => mailServices.id),
    status: text("status").notNull().default("unchecked").$type<"unchecked" | "passing" | "failing">(),
    checks: jsonb("checks").$type<DomainCheck>(),
    dkimSelector: text("dkim_selector"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    passesInRow: integer("passes_in_row").notNull().default(0),
    failsInRow: integer("fails_in_row").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.domainId, t.serviceId] }), index("domain_service_checks_service_idx").on(t.serviceId)],
);

export type BounceReportKind = "hard" | "soft" | "complaint" | "unsubscribed" | "other";
export type BounceReportSource = "resend" | "ses" | "postmark" | "sendgrid" | "mailbox";
export type BounceMatched = "campaign" | "test" | "confirmation" | "address_only" | "none";
export type BounceAction = "do_not_mail" | "counted" | "none";

export const bounceReports = pgTable(
  "bounce_reports",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull().$type<BounceReportSource>(),
    serviceId: text("service_id").references(() => mailServices.id),
    mailboxId: text("mailbox_id").references(() => bounceMailboxes.id),
    deliveryKey: text("delivery_key").notNull().unique("bounce_reports_delivery_key"),
    kind: text("kind").notNull().$type<BounceReportKind>(),
    address: text("address"),
    code: text("code"),
    detail: text("detail"),
    matched: text("matched").notNull().$type<BounceMatched>(),
    campaignId: text("campaign_id"),
    contactId: text("contact_id"),
    action: text("action").notNull().$type<BounceAction>(),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bounce_reports_list_idx").on(t.receivedAt.desc(), t.id.desc()), index("bounce_reports_address_idx").on(t.address).where(sql`address IS NOT NULL`)],
);

export type MailboxSecurity = "tls" | "starttls";
export type MailboxAfterRead = "move" | "seen" | "delete";
export type MailboxState = "unchecked" | "reading" | "failing" | "unreadable";

/** One live per install, its password sealed. */
export const bounceMailboxes = pgTable(
  "bounce_mailboxes",
  {
    id: text("id").primaryKey(),
    address: text("address").notNull(),
    host: text("host").notNull(),
    port: integer("port").notNull().default(993),
    security: text("security").notNull().default("tls").$type<MailboxSecurity>(),
    username: text("username").notNull(),
    secretBox: text("secret_box").notNull(),
    folder: text("folder").notNull().default("INBOX"),
    afterRead: text("after_read").notNull().default("move").$type<MailboxAfterRead>(),
    // The SQL default names another folder; the code always sets it (`MOVE_TO`).
    moveTo: text("move_to").notNull(),
    state: text("state").notNull().default("unchecked").$type<MailboxState>(),
    stateWords: text("state_words"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    uidValidity: bigint("uid_validity", { mode: "number" }),
    lastUid: bigint("last_uid", { mode: "number" }).notNull().default(0),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    practice: boolean("practice").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  () => [uniqueIndex("bounce_mailboxes_one_live_key").on(sql`(true)`).where(sql`removed_at IS NULL`)],
);
export type BounceMailbox = typeof bounceMailboxes.$inferSelect;

export const addressHealth = pgTable("address_health", {
  normalizedEmail: text("normalized_email").primaryKey(),
  softInRow: integer("soft_in_row").notNull().default(0),
  lastSoftAt: timestamp("last_soft_at", { withTimezone: true }),
  lastDeliveredAt: timestamp("last_delivered_at", { withTimezone: true }),
  /** When the last message an unsigned report counted against was sent. */
  unsignedThrough: timestamp("unsigned_through", { withTimezone: true }),
});

export type DmarcPolicy = "none" | "quarantine" | "reject";
export type DmarcVerdict = "pass" | "fail";

/** Kept once by who sent it and its id, so a copy sent or read twice counts once. */
export const dmarcReports = pgTable(
  "dmarc_reports",
  {
    id: text("id").primaryKey(),
    mailboxId: text("mailbox_id").references(() => bounceMailboxes.id, { onDelete: "set null" }),
    orgName: text("org_name").notNull(),
    orgEmail: text("org_email"),
    reportId: text("report_id").notNull(),
    domain: text("domain").notNull(),
    domainId: text("domain_id").references(() => sendingDomains.id, { onDelete: "set null" }),
    policy: text("policy").$type<DmarcPolicy>(),
    beginsAt: timestamp("begins_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    messages: integer("messages").notNull(),
    passed: integer("passed").notNull(),
    failed: integer("failed").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("dmarc_reports_org_report_key").on(sql`lower(${t.orgName})`, t.reportId), index("dmarc_reports_domain_idx").on(t.domainId, t.endsAt)],
);

export const dmarcRows = pgTable(
  "dmarc_rows",
  {
    reportId: text("report_id")
      .notNull()
      .references(() => dmarcReports.id, { onDelete: "cascade" }),
    n: integer("n").notNull(),
    sourceIp: text("source_ip").notNull(),
    messages: integer("messages").notNull(),
    disposition: text("disposition").$type<DmarcPolicy>(),
    dkim: text("dkim").$type<DmarcVerdict>(),
    spf: text("spf").$type<DmarcVerdict>(),
    passed: boolean("passed").notNull(),
    headerFrom: text("header_from"),
    dkimDomain: text("dkim_domain"),
    spfDomain: text("spf_domain"),
  },
  (t) => [primaryKey({ columns: [t.reportId, t.n] })],
);

export const sendingDomainDays = pgTable(
  "sending_domain_days",
  {
    domainId: text("domain_id")
      .notNull()
      .references(() => sendingDomains.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    /** Fixed when the row is made; null when the slow start was off. */
    cap: integer("cap"),
    sent: integer("sent").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.domainId, t.day] })],
);
