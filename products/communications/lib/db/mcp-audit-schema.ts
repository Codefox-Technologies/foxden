import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Culpeo's slice of the fleet-wide MCP audit rail (migration 0031), the same six tables as Corsac, Pampas, Library
 * and Cape, kept identical.
 *
 * Every MCP tool call appends one `mcpCallOut` row, which a flush piggybacked on the MCP request POSTs to Admin's
 * `/api/mcp/events`; the same visit polls Admin's directives and folds them into `mcpDisabled*` /
 * `mcpToolCallLimits`, which the dispatch path reads before a tool runs. Driven from `lib/mcp/directives.ts`.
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
