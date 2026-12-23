import type { AppId } from "@codefox/shared/contracts/events.ts";
import { boolean, check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities } from "./identity";

/**
 * **The key authenticates; it does not authorize.** No role here on purpose: what the holder may do is their
 * live grant, read on every request, so a demoted person's key loses its powers too.
 * Only the key's keyed hash is stored, under the `mcp` purpose and not `session`, so a leaked key cannot be
 * replayed as a console cookie.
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
    label: text("label").notNull(),
    /** The key's kind and 8 characters, enough to tell two keys apart in a list. */
    prefix: text("prefix").notNull(),
    /**
     * `admin` (`cfa_`) or `suite` (`cfs_`, the gateway at POST /api/suite/mcp). Checked with the prefix on every
     * request, so neither kind opens the other's door.
     */
    resource: text("resource", { enum: ["admin", "suite"] }).notNull().default("admin"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /**
     * Null: works until revoked. Past it, a key is refused exactly like a revoked one, on every path that checks a
     * key.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** An agent's key only: the apps it is limited to (migration 0072). Null is every app the agent holds. */
    onlyApps: text("only_apps").array().$type<AppId[]>(),
    /** An agent's key only: it may change nothing. */
    readOnly: boolean("read_only").notNull().default(false),
    /** An agent's key only: what reaches outside the company goes without waiting for a person. */
    sendsAlone: boolean("sends_alone").notNull().default(false),
    /** Revoked, never deleted: audit rows refer to key ids. */
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by").references(() => identities.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("mcp_api_keys_identity_idx").on(t.identityId, t.createdAt),
    check("mcp_api_keys_label_len_ck", sql`char_length(${t.label}) between 1 and 64`),
    check("mcp_api_keys_only_apps_ck", sql`${t.onlyApps} is null or cardinality(${t.onlyApps}) > 0`),
    check("mcp_api_keys_resource_ck", sql`${t.resource} in ('admin', 'suite')`),
  ],
);
