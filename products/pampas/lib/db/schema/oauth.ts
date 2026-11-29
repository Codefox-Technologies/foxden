import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * The OAuth 2.1 dance for POST /api/mcp (migration 0013). Only the short-lived
 * half lives here — the registered client and the single-use code. The token
 * the dance ends in is an ordinary `pfk_` row in `api_keys`.
 */
export const oauthClients = pgTable("oauth_clients", {
  clientId: text("client_id").primaryKey(), // `mcpc_…` (DCR) or a CIMD https URL
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  // Migration 0014: sha256 of a hand-made confidential client's secret (null =
  // public, PKCE only), and whether an admin created it in Settings.
  secretHash: text("client_secret_hash"),
  manual: boolean("manual").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const oauthAuthCodes = pgTable("oauth_auth_codes", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(), // sha256 hex of the raw code
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.clientId, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
