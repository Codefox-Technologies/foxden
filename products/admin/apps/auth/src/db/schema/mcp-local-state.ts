import { check, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { appId } from "./enums";

/**
 * The directive stream's current state, so the request path is one indexed lookup. `publishDirective` updates
 * these tables in the same transaction as the `mcp_directives` insert, so Admin's own server feels a directive
 * at once.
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
    /** `null` and no row both mean uncapped. */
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
