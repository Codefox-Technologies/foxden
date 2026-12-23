/** Mirrors the columns of 0022, which is normative, and 0027. */
import { boolean, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { LogoType } from "./renders";
import { bytea } from "./types";

/** Every Fennec event taken, by Fennec's own id, so a resent one is absorbed. */
export const fennecEventsSeen = pgTable(
  "fennec_events_seen",
  {
    organisationId: text("organisation_id").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.eventId] })],
);

/** An admin's Fennec settings: who manages a client space Fennec's events make (NULL: the oldest active admin). */
export const fennecSettings = pgTable("fennec_settings", {
  organisationId: text("organisation_id").primaryKey(),
  defaultManagerId: text("default_manager_id"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** What Library last heard of a Fennec company: its name, when, and the note written when it ended there. */
export const fennecCompanies = pgTable(
  "fennec_companies",
  {
    organisationId: text("organisation_id").notNull(),
    companyId: text("company_id").notNull(),
    name: text("name").notNull(),
    namedAt: timestamp("named_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    note: text("note"),
    /** When the brain first gave the company a space (0083): once, ever. */
    brainSpaceAt: timestamp("brain_space_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.companyId] })],
);

/** Who works on each account, as Fennec last said it, by address (0109, lib/integrations/fennec/accounts.ts). */
export const fennecAccounts = pgTable(
  "fennec_accounts",
  {
    organisationId: text("organisation_id").notNull(),
    companyId: text("company_id").notNull(),
    people: text("people").array().notNull(),
    saidAt: timestamp("said_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.companyId] })],
);

/** Each Fennec document moved in, and the file page it became. */
export const fennecDocuments = pgTable(
  "fennec_documents",
  {
    organisationId: text("organisation_id").notNull(),
    documentId: text("document_id").notNull(),
    pageId: text("page_id").notNull(),
    versions: integer("versions").notNull(),
    movedBy: text("moved_by"),
    movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.documentId] })],
);

/** What Library last read of a room's Fennec deal (0027): its title and page, its company, and the company's brand kit. */
export const fennecRooms = pgTable(
  "fennec_rooms",
  {
    organisationId: text("organisation_id").notNull(),
    roomId: text("room_id").notNull(),
    dealId: text("deal_id").notNull(),
    dealTitle: text("deal_title"),
    dealUrl: text("deal_url"),
    companyId: text("company_id"),
    companyName: text("company_name"),
    accent: text("accent"),
    logo: bytea("logo"),
    logoType: text("logo_type").$type<LogoType>(),
    logoSha256: text("logo_sha256"),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.roomId] })],
);

/** What a deal-document step last heard from Fennec about the deal's document (0027): its kind, its signed step, its signatory. */
export const fennecGateDocuments = pgTable(
  "fennec_gate_documents",
  {
    organisationId: text("organisation_id").notNull(),
    stepId: text("step_id").notNull(),
    roomId: text("room_id").notNull(),
    dealId: text("deal_id").notNull(),
    kind: text("kind").notNull(),
    kindLabel: text("kind_label"),
    signedStep: text("signed_step").notNull(),
    milestoneListed: boolean("milestone_listed").notNull(),
    signatoryName: text("signatory_name"),
    signatoryEmail: text("signatory_email"),
    paperStatus: text("paper_status"),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.stepId] })],
);
