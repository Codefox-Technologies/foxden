import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { appId } from "./enums";
import { identities } from "./identity";

/**
 * Every MCP tool call in the estate, one row.
 *
 * Structural rules are enforced in migration `0011_mcp_call_events.sql` and
 * asserted by `tests/integration/mcp-schema.test.ts`. The one worth restating
 * here for the drizzle reader: **no content**. `bytes_in` / `bytes_out` are
 * size metrics, never payloads — same rule as `llm_usage`.
 */
export const mcpCallEvents = pgTable(
  "mcp_call_events",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    /** Producer-assigned, per-app unique. Same reasoning as `llm_usage`'s
     *  `(app, request_id)` composite. */
    requestId: text("request_id").notNull(),
    /** Product-local opaque. Admin does not join it against anything. */
    keyRef: text("key_ref").notNull(),
    /** The caller's identity as the product knows it. */
    identityRef: text("identity_ref").notNull(),
    tool: text("tool").notNull(),
    /** `succeeded` | `failed` | `refused`. `refused` = control plane refused. */
    status: text("status").notNull(),
    /** `safeErrorCode`-shaped snake_case, never free text. Null on success. */
    errorCode: text("error_code"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
    bytesIn: bigint("bytes_in", { mode: "number" }).notNull().default(0),
    bytesOut: bigint("bytes_out", { mode: "number" }).notNull().default(0),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("mcp_call_events_app_request_id_uq").on(t.app, t.requestId),
    index("mcp_call_events_app_started_idx").on(t.app, t.startedAt),
    // The console's activity page reads every app's calls newest first, a page at a time (migration 0044).
    index("mcp_call_events_started_idx").on(t.startedAt, t.id),
    index("mcp_call_events_identity_idx").on(t.app, t.identityRef, t.startedAt),
    index("mcp_call_events_tool_idx").on(t.app, t.tool, t.startedAt),
    check(
      "mcp_call_events_status_ck",
      sql`${t.status} IN ('succeeded', 'failed', 'refused')`,
    ),
  ],
);

/**
 * Desired-state deltas admin publishes for producers to poll and apply.
 *
 * Discriminated by `kind`; only one of `keyRef`/`identityRef`/`tool` is set
 * per row (a CHECK constraint in the migration enforces this). `callsPerDay`
 * is only meaningful on `app.limit.set`.
 */
export const mcpDirectives = pgTable(
  "mcp_directives",
  {
    id: text("id").primaryKey(),
    /** Zero-padded 20-digit lexicographic cursor. Same shape as the access
     *  feed's revocation cursor. */
    cursor: text("cursor").notNull(),
    kind: text("kind").notNull(),
    app: appId("app").notNull(),
    keyRef: text("key_ref"),
    identityRef: text("identity_ref"),
    tool: text("tool"),
    /** `null` on `app.limit.set` means "uncapped"; absent on other kinds. */
    callsPerDay: integer("calls_per_day"),
    reason: text("reason"),
    publishedBy: text("published_by").references(() => identities.id, {
      onDelete: "set null",
    }),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("mcp_directives_app_cursor_uq").on(t.app, t.cursor),
    index("mcp_directives_cursor_idx").on(t.cursor),
  ],
);

/**
 * What the team learned from one kind of failed call (migration `0046_mcp_failure_notes.sql`): a person's note and
 * where the fix stands, keyed by product, tool and the error code the product reported (`''` when it sent none).
 * A note is the person's own words, never a copy of a call's arguments or answer.
 */
export const mcpFailureNotes = pgTable(
  "mcp_failure_notes",
  {
    app: appId("app").notNull(),
    tool: text("tool").notNull(),
    errorCode: text("error_code").notNull().default(""),
    /** `open` | `fixed` | `expected`. */
    state: text("state").notNull().default("open"),
    note: text("note").notNull().default(""),
    updatedBy: text("updated_by").references(() => identities.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.app, t.tool, t.errorCode] }),
    check("mcp_failure_notes_state_ck", sql`${t.state} IN ('open', 'fixed', 'expected')`),
  ],
);
