import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * OAuth 2.1 authorization for the Corsac MCP server.
 * Corsac acts as its OWN authorization server so an MCP client (Claude Code,
 * Claude Desktop) can authenticate a real teammate through the browser with no
 * pre-shared secret — the same posture Fennec's MCP already ships.
 *
 * The issued access token is NOT a new credential class: it is an ordinary
 * per-user `csk_` API key (`api_keys`), so it authenticates on `/api/mcp`
 * through the existing `verifyBearer` path and is revoked in the same place
 * (Settings → API keys). These two tables carry only the short-lived OAuth
 * dance — the registered client and the single-use authorization code.
 */

/**
 * OAuth clients: dynamically registered (RFC 7591), fetched from a Client ID
 * Metadata Document, or created by hand in Settings → API keys (`manual`, 0024).
 * DCR and CIMD rows are public — PKCE plus an exact `redirect_uri` match
 * protect the exchange. A hand-made client may be confidential, in which case
 * `clientSecretHash` holds its secret's sha256 and the token endpoint demands it.
 */
export const oauthClients = pgTable("oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  clientSecretHash: text("client_secret_hash"),
  manual: boolean("manual").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Short-lived, single-use authorization codes (RFC 6749 §4.1 + PKCE RFC 7636).
 * Only the code's sha256 digest is stored (parity with `api_keys` and the
 * password-reset tokens — a DB dump never yields a usable code). `consumedAt`
 * is flipped atomically at exchange; `codeChallenge` is the client's S256
 * challenge, verified against the `code_verifier` presented at the token
 * endpoint.
 */
export const oauthAuthCodes = pgTable("oauth_auth_codes", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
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
