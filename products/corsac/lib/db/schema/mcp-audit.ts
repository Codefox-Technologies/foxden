import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Corsac's slice of the fleet-wide MCP audit rail (migration 0021).
 *
 * Two directions, both driven from `lib/mcp/directives.ts`:
 *
 * - Every MCP tool dispatch appends one `mcpCallOut` row. A flush piggybacked
 *   on the MCP request handler POSTs pending rows to admin's `/api/mcp/events`
 *   and stamps `postedAt` — Corsac is a Next app with no worker process, so
 *   the cadence rides the requests themselves (Arctic's pattern, not Fennec's
 *   cron).
 * - The same visit polls admin's directive stream, folds each directive into
 *   `mcpDisabled*` / `mcpToolCallLimits`, and advances the singleton
 *   `mcpDirectiveCursor`. The dispatch path reads those tables BEFORE running
 *   a tool.
 *
 * The row shapes are dictated by
 * `@codefox/shared/contracts/mcp-events-client.ts` — nothing about admin's
 * contract lives in this product's code, only the storage.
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
