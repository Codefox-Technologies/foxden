import { check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities } from "./identity";

/**
 * Personal bearer credentials for this service's own MCP server.
 *
 * **The key authenticates; it does not authorize.** There is no role on this
 * table on purpose: what the holder may do is their live `management` grant,
 * read at authentication time on every request. A role copied here would be a
 * second answer to "what may this person do", and a stale second answer always
 * favours the key — demote somebody in the console and their MCP client would
 * keep the powers they held the day the key was minted.
 *
 * The raw key exists in exactly two places: the response that minted it, and
 * the client the person pasted it into. What is stored is its keyed hash under
 * the `mcp` purpose — a different purpose from `session` precisely so that a
 * key leaked out of a config file cannot be replayed as a console cookie.
 */
export const mcpApiKeys = pgTable(
  "mcp_api_keys",
  {
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    /** HMAC-SHA256 hex under `purposeKey('mcp')`. Never logged, never returned. */
    tokenHash: text("token_hash").notNull().unique(),
    /** What the holder called it — "laptop", "desktop", "ci". */
    label: text("label").notNull(),
    /** `cfa_` + 8 characters, enough to tell two keys apart in a list. */
    prefix: text("prefix").notNull(),
    /**
     * Which endpoint the key opens: `admin` (`cfa_`, POST /api/mcp) or `suite`
     * (`cfs_`, the `foxden` gateway at POST /api/suite/mcp). Checked with the
     * prefix on every request, so neither kind opens the other's door.
     */
    resource: text("resource", { enum: ["admin", "suite"] }).notNull().default("admin"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /**
     * Optional expiry (migration 0038). Null = works until revoked, which is
     * every key minted before it. Past this instant a key is refused exactly
     * like a revoked one, on every path that checks a key.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Revoked, never deleted: audit rows refer to key ids. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by").references(() => identities.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("mcp_api_keys_identity_idx").on(t.identityId, t.createdAt),
    check("mcp_api_keys_label_len_ck", sql`char_length(${t.label}) between 1 and 64`),
    check("mcp_api_keys_resource_ck", sql`${t.resource} in ('admin', 'suite')`),
  ],
);
