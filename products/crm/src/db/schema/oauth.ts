import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

// OAuth 2.1 authorization for the Fennec MCP server. The CRM is its own
// authorization server: a teammate authenticates in the browser (the existing
// Google SSO / crm_session), and the issued access token is a per-user MCP API
// key (mcp_api_keys) — so Claude Code's "authenticate" flow replaces manual key
// pasting while reusing the same hashed, revocable, per-user token model.

// Dynamically-registered public clients (RFC 7591). Claude Code registers
// itself with a loopback redirect_uri (http://localhost:PORT/callback) and no
// secret — PKCE + exact redirect_uri match are what protect the exchange, so we
// store no client_secret. client_id is unguessable (mcpc_<random>).
//
// The exception (0087): a client an operator creates by hand in Settings → MCP
// access, for claude.ai's "Use your own OAuth client". `manual` marks those so
// the settings list shows only them; a confidential one also carries the
// sha256 of its secret, which the token endpoint checks.
export const oauthClients = pgTable("oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  clientSecretHash: text("client_secret_hash"),
  manual: boolean("manual").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Short-lived authorization codes (RFC 6749 + PKCE RFC 7636). Only the code's
// HMAC hash is stored (keyed by APP_SECRET via hashToken(_, "oauth-code")), like
// every other opaque token here. Single-use: consumedAt is flipped atomically at
// exchange. codeChallenge is the client's S256 challenge, verified against the
// presented code_verifier at the token endpoint.
export const oauthAuthCodes = pgTable(
  "oauth_auth_codes",
  {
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
  },
  (t) => [index("oauth_auth_codes_client_idx").on(t.clientId)],
);
