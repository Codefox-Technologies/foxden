import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { identities } from "./identity";

/**
 * The OAuth 2.1 authorization server in front of this console's own MCP
 * endpoint — so claude.ai's "Add custom connector" can connect with nothing
 * but the URL. The grant logic is `@codefox/shared/mcp/oauth.ts`; these are
 * the two tables its `OAuthStore` port writes through
 * (`modules/mcp-oauth/store.ts`).
 *
 * **Named `mcp_oauth_*`, not `oauth_*`,** because `oauth_clients` and
 * `auth_codes` already exist here and mean something else: the suite IdP's
 * closed registry of *products* and the 60-second codes that mint their
 * assertions. An MCP client is not a product, and one table holding both would
 * let a row registered anonymously by DCR sit beside `recall` and `fennec`.
 *
 * The access token is not stored here at all. The token endpoint mints an
 * ordinary `cfa_` key in `mcp_api_keys`, so an OAuth connection authenticates,
 * is listed and is revoked exactly like a pasted one.
 */

/**
 * Clients from Dynamic Client Registration (`mcpc_…` ids), written through
 * from a fetched Client ID Metadata Document (the id IS the https URL of the
 * document), or made by hand on the MCP page (`manual`, migration 0022). Only
 * a hand-made confidential client has a secret; every other one is public, and
 * PKCE plus the redirect-URI allowlist carry it.
 */
export const mcpOauthClients = pgTable("mcp_oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  // Migration 0022: sha256 of a hand-made confidential client's secret (null =
  // public, PKCE only), and whether an admin created it on the MCP page.
  secretHash: text("client_secret_hash"),
  manual: boolean("manual").notNull().default(false),
  // Migration 0038: the agent a machine client stands for. Set only on a client
  // made for an agent identity; the client_credentials grant answers only for
  // such a row, so no person's client can use it.
  agentIdentityId: text("agent_identity_id").references(() => identities.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Single-use, five-minute authorization codes. Only the code's sha256 is kept;
 * `consumed_at` is flipped by a guarded UPDATE so a replay loses the race.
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
