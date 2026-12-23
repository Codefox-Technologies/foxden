import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { identities } from "./identity";

/**
 * The OAuth 2.1 server in front of the MCP gateway; the grant logic is `@codefox/shared/mcp/oauth.ts`.
 * **Named `mcp_oauth_*`** because `oauth_clients` and `auth_codes` are the suite sign-in's closed registry of
 * *products*: an anonymously registered client must never sit beside them.
 * The access token is not stored here: the token endpoint mints an ordinary key in `mcp_api_keys`, so it is
 * listed and revoked like any other.
 */

/**
 * From Dynamic Client Registration (`mcpc_…`), a fetched Client ID Metadata Document (the id IS its https
 * URL), or made by hand. Only a hand-made confidential client has a secret; every other is public, held by
 * PKCE and the redirect-URI allowlist.
 */
export const mcpOauthClients = pgTable("mcp_oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  // sha256 of a hand-made confidential client's secret. Null: public, PKCE only.
  secretHash: text("client_secret_hash"),
  manual: boolean("manual").notNull().default(false),
  // Set only on a client made for an agent. The client_credentials grant answers only for such a row, so no
  // person's client can use it.
  agentIdentityId: text("agent_identity_id").references(() => identities.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Single-use, five minutes. Only the code's sha256 is kept; `consumed_at` is flipped by a guarded UPDATE, so a
 * replay loses the race.
 */
export const mcpOauthCodes = pgTable(
  "mcp_oauth_codes",
  {
    id: text("id").primaryKey(),
    codeHash: text("code_hash").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => mcpOauthClients.clientId, { onDelete: "cascade" }),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    scope: text("scope"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("mcp_oauth_codes_client_idx").on(t.clientId)],
);
