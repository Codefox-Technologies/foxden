/**
 * The chassis tables as Drizzle sees them; must match the SQL in `./chassis.mjs`. A product's `db/schema`
 * re-exports these. One whose table differs on purpose (Fennec's enum `job_outbox.status`) keeps its own
 * definition.
 */
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { SuiteEvent } from "../contracts/suite-events.ts";

// inbox@1

export const inboxNotices = pgTable(
  "inbox_notices",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    topic: text("topic").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    href: text("href"),
    actorName: text("actor_name"),
    tone: text("tone"),
    /** Unread notices with the same key are one, counted. */
    groupKey: text("group_key"),
    count: integer("count").notNull().default(1),
    /** False for a notice kept only for the digest. */
    inInbox: boolean("in_inbox").notNull().default(true),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("inbox_notices_user_idx").on(t.userId, t.createdAt.desc(), t.id.desc()),
    uniqueIndex("inbox_notices_group_uq").on(t.userId, t.groupKey).where(sql`read_at IS NULL AND group_key IS NOT NULL`),
  ],
);

export const inboxChoices = pgTable(
  "inbox_choices",
  {
    userId: text("user_id").notNull(),
    topic: text("topic").notNull(),
    inbox: boolean("inbox").notNull(),
    emailWhen: text("email_when").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topic] })],
);

// job_outbox@1

export const jobOutbox = pgTable(
  "job_outbox",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    status: text("status").notNull().default("pending"), // 'pending' | 'running' | 'done' | 'failed' | 'dead'
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    idempotencyKey: text("idempotency_key").unique(),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedBy: text("locked_by"),
    leaseGeneration: integer("lease_generation").notNull().default(0),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("job_outbox_poll_idx").on(t.status, t.runAt),
    index("job_outbox_running_lease_idx").on(t.leaseExpiresAt),
  ],
);

// suite_event_outbox@1

export const suiteEventOutbox = pgTable(
  "suite_event_outbox",
  {
    id: text("id").primaryKey(),
    event: jsonb("event").$type<SuiteEvent>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("suite_event_outbox_pending_idx").on(t.createdAt).where(sql`${t.postedAt} is null`)],
);

// mcp_audit_rail@1. Every dispatch appends one `mcpCallOut` row for Admin. Admin's directives fold into
// `mcpDisabled*` and `mcpToolCallLimits`, read before any tool runs, and advance the singleton
// `mcpDirectiveCursor`.

export const mcpCallOut = pgTable(
  "mcp_call_out",
  {
    id: text("id").primaryKey(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [
    index("mcp_call_out_pending_idx").on(t.createdAt).where(sql`${t.postedAt} is null`),
    index("mcp_call_out_window_idx").on(sql`(${t.payload} ->> 'identityRef')`, sql`(${t.payload} ->> 'tool')`, t.createdAt),
  ],
);

export const mcpDirectiveCursor = pgTable("mcp_directive_cursor", {
  id: text("id").primaryKey().default("singleton"),
  cursor: text("cursor").notNull().default("00000000000000000000"),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
});

export const mcpDisabledKeys = pgTable("mcp_disabled_keys", {
  keyRef: text("key_ref").primaryKey(),
  reason: text("reason"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
});

export const mcpDisabledIdentities = pgTable("mcp_disabled_identities", {
  identityRef: text("identity_ref").primaryKey(),
  reason: text("reason"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
});

export const mcpDisabledTools = pgTable("mcp_disabled_tools", {
  tool: text("tool").primaryKey(),
  reason: text("reason"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
});

export const mcpToolCallLimits = pgTable("mcp_tool_call_limits", {
  tool: text("tool").primaryKey(),
  callsPerDay: integer("calls_per_day"),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
});

// api_idempotency@1: what `http/idempotency.ts` reads and writes. `status` 0 is a call still at work.

export const apiIdempotency = pgTable("api_idempotency", {
  key: text("key").primaryKey(),
  requestSha256: text("request_sha256").notNull(),
  status: integer("status").notNull(),
  body: jsonb("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
