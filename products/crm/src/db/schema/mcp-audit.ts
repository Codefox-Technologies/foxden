import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Fennec's slice of the fleet-wide MCP audit rail (migration 0061).
 *
 * Two directions:
 * - Every MCP tool dispatch appends one `mcpCallOut` row (transactional with
 *   the call). A background worker (`worker/mcp-producer.ts`) POSTs pending
 *   rows to admin's `/api/mcp/events` and stamps `postedAt`.
 * - The same worker polls admin's directive stream, applies each directive
 *   into `mcpDisabled*` / `mcpToolCallLimits`, and advances the single-row
 *   `mcpDirectiveCursor`. The MCP request handler consults those tables
 *   BEFORE dispatching a tool (see `modules/mcp-directives/service.ts`).
 *
 * The row shapes are dictated by
 * `@codefox/shared/contracts/mcp-events-client.ts` — nothing about admin's
 * contract lives in this product's code, only the storage.
 */
export const mcpCallOut = pgTable("mcp_call_out", {
  id: text("id").primaryKey(),
  payload: jsonb("payload").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  postedAt: timestamp("posted_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
});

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
