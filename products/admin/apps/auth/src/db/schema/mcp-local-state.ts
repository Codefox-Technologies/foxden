import { check, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { appId } from "./enums";

/**
 * Projected state of the directive stream, kept locally so the request path
 * is one indexed lookup rather than a fold over `mcp_directives`. See
 * `0013_mcp_local_state.sql`.
 *
 * Admin's `publishDirective` updates these tables in the same transaction as
 * the `mcp_directives` insert, so admin's own MCP server feels a directive
 * the instant it is published — without a poll it does not have.
 */

export const mcpDisabledKeys = pgTable(
  "mcp_disabled_keys",
  {
    app: appId("app").notNull(),
    keyRef: text("key_ref").notNull(),
    reason: text("reason"),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.app, t.keyRef] })],
);

export const mcpDisabledIdentities = pgTable(
  "mcp_disabled_identities",
  {
    app: appId("app").notNull(),
    identityRef: text("identity_ref").notNull(),
    reason: text("reason"),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.app, t.identityRef] })],
);

export const mcpDisabledTools = pgTable(
  "mcp_disabled_tools",
  {
    app: appId("app").notNull(),
    tool: text("tool").notNull(),
    reason: text("reason"),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.app, t.tool] })],
);

export const mcpToolCallLimits = pgTable(
  "mcp_tool_call_limits",
  {
    app: appId("app").notNull(),
    tool: text("tool").notNull(),
    /** `null` means uncapped; absent (no row) also means uncapped by default. */
    callsPerDay: integer("calls_per_day"),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.app, t.tool] }),
    check(
      "mcp_tool_call_limits_range_ck",
      sql`${t.callsPerDay} IS NULL OR (${t.callsPerDay} BETWEEN 1 AND 1000000)`,
    ),
  ],
);
