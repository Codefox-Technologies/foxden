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

/** **No content**: `bytes_in` and `bytes_out` are sizes, never payloads. The migration enforces the rest. */
export const mcpCallEvents = pgTable(
  "mcp_call_events",
  {
    id: text("id").primaryKey(),
    app: appId("app").notNull(),
    requestId: text("request_id").notNull(),
    /** The product's own opaque reference: Admin joins it to nothing. */
    keyRef: text("key_ref").notNull(),
    identityRef: text("identity_ref").notNull(),
    tool: text("tool").notNull(),
    /** `succeeded` | `failed` | `refused` (by the control plane). */
    status: text("status").notNull(),
    /** `safeErrorCode`-shaped, never free text. Null on success. */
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
 * Deltas producers poll and apply. Only one of `keyRef`/`identityRef`/`tool` is set per row (a CHECK enforces
 * it). `callsPerDay` is only for `app.limit.set`.
 */
export const mcpDirectives = pgTable(
  "mcp_directives",
  {
    id: text("id").primaryKey(),
    /** Zero-padded 20 digits, so cursors compare as strings. */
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

/** Kept as data: nothing reads or writes it any more. */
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
