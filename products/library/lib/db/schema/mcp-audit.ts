import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Library's slice of the suite's MCP audit rail (migration 0007), driven from `lib/mcp/directives.ts`
 * by `@codefox/shared/mcp/audit-rail.ts`: every tool call appends a `mcpCallOut` row, flushed to
 * Admin on the request path, and Admin's directives fold into the `mcpDisabled*` and
 * `mcpToolCallLimits` tables, read before a tool runs. The same six tables as Corsac's and Pampas'.
 */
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
  (t) => [index("mcp_call_out_pending_idx").on(t.createdAt)],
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
