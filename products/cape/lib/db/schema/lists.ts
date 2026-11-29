import { boolean, bigint, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";
import type { ListMapping } from "@/lib/lists/types";

/** Plan 03 P6: a column mapping saved under a name — SQL 0048 is normative. */
export const listTemplates = pgTable("list_templates", {
  id: text("id").primaryKey(), // ltp_
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
  mapping: jsonb("mapping").$type<ListMapping>().notNull(),
  headers: jsonb("headers").$type<string[]>().notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Plan 03 P6: one uploaded list (`lst_`) — SQL 0048 is normative. */
export const lists = pgTable("lists", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id"),
  name: text("name").notNull(),
  state: text("state").notNull().default("uploaded"), // `ListState`
  purpose: text("purpose"), // 'reply' | 'service' | 'sales'
  salesBasis: text("sales_basis"), // 'evidence' | 'own-b2b'
  dedupe: text("dedupe"), // 'list' | 'client'
  numberId: text("number_id"),
  importCustomers: boolean("import_customers").notNull().default(false),
  mapping: jsonb("mapping").$type<ListMapping | null>(),
  templateId: text("template_id"),
  fileName: text("file_name").notNull(),
  fileFormat: text("file_format").notNull(), // 'csv' | 'tsv' | 'xlsx'
  fileBytes: bigint("file_bytes", { mode: "number" }).notNull(),
  fileSha256: text("file_sha256").notNull(),
  storageKey: text("storage_key").notNull(),
  headers: jsonb("headers").$type<string[] | null>(),
  sample: jsonb("sample").$type<string[][] | null>(),
  rowsTotal: integer("rows_total"),
  rowsDone: integer("rows_done").notNull().default(0),
  rowsAccepted: integer("rows_accepted").notNull().default(0),
  rowsRejected: integer("rows_rejected").notNull().default(0),
  customersRecorded: integer("customers_recorded").notNull().default(0),
  error: text("error"),
  workerId: text("worker_id"),
  workerAt: timestamp("worker_at", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  mappedBy: text("mapped_by"),
  mappedAt: timestamp("mapped_at", { withTimezone: true }),
  readyAt: timestamp("ready_at", { withTimezone: true }),
  archivedBy: text("archived_by"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /** 0053 (plan 03 P7): the campaign it is in — one of its own client and kind of call. */
  campaignId: text("campaign_id"),
}, t => [index("lists_tenant_idx").on(t.tenantId, t.createdAt)]);

/** Plan 03 P6: one kept row of a list (`led_`) — SQL 0048 is normative. */
export const leads = pgTable("leads", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  listId: text("list_id").notNull(),
  rowNumber: integer("row_number").notNull(),
  name: text("name").notNull(),
  company: text("company"),
  email: text("email"),
  reference: text("reference"),
  fields: jsonb("fields").$type<{ label: string; value: string }[]>().notNull().default([]),
  warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
  customerRecordId: text("customer_record_id"),
  state: text("state").notNull().default("new"), // 'new' | 'previewing' | 'resting' | 'blocked' (0053) | 'done'
  claimedBy: text("claimed_by"),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  skippedAt: timestamp("skipped_at", { withTimezone: true }),
  skips: integer("skips").notNull().default(0),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: text("closed_by"),
  closeReason: text("close_reason"), // `LeadCloseReason` (lib/campaigns/types.ts)
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** 0053 (plan 03 P7): where the retry engine left it — when it may be called again and on which number; the verdict of its
   * last attempt (`retry` | `close` | `held`), why, and that attempt; its own caller ID (the chain's first link). */
  nextEligibleAt: timestamp("next_eligible_at", { withTimezone: true }),
  nextNumberId: text("next_number_id"),
  callerNumberId: text("caller_number_id"),
  verdict: text("verdict"),
  verdictReason: text("verdict_reason"),
  verdictAttemptId: text("verdict_attempt_id"),
  verdictAt: timestamp("verdict_at", { withTimezone: true }),
});

/** Plan 03 P6: a lead's numbers in the order they are tried (`lnm_`) — SQL 0048 is normative. */
export const leadNumbers = pgTable("lead_numbers", {
  id: text("id").primaryKey(),
  leadId: text("lead_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  e164: text("e164").notNull(),
  kind: text("kind").notNull(),
  position: smallint("position").notNull(),
  label: text("label"),
  raw: text("raw").notNull(),
  active: boolean("active").notNull(),
  inactiveReason: text("inactive_reason"),
  zone: text("zone").notNull(),
  zoneSource: text("zone_source").notNull(),
});

/** Plan 03 P6: a row that could not be kept, as uploaded, and why — SQL 0048 is normative. */
export const listRowsRejected = pgTable("list_rows_rejected", {
  listId: text("list_id").notNull(),
  rowNumber: integer("row_number").notNull(),
  reason: text("reason").notNull(),
  detail: text("detail"),
  cells: jsonb("cells").$type<string[]>().notNull(),
}, t => [primaryKey({ columns: [t.listId, t.rowNumber] })]);
