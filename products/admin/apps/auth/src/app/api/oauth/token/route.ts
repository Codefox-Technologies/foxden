import { OAuthError, clientDisplayName } from "@codefox/shared/mcp/oauth.ts";
import { createTokenRoute } from "@codefox/shared/mcp/oauth-routes.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { McpKeyRefused, createAgentTokenKey } from "@/modules/mcp-keys/service";
import { mcpOAuth } from "@/modules/mcp-oauth/instance";
import { agentOfClient, codeScope, issueOAuthSuiteKey } from "@/modules/mcp-oauth/service";

/**
 * `POST /api/oauth/token` for authorization code + PKCE (RFC 6749 §4.1.3,
 * RFC 7636); the grant and the wire are `createTokenRoute`. A public client
 * (CIMD, DCR, or one made by hand without a secret) is identified by client_id
 * alone; a confidential one made on the MCP page must also present its secret,
 * by HTTP Basic or in the form (§2.3.1), and a missing or wrong one is a 401
 * before the code is touched.
 *
 * The access token is a `cfs_` key for the `foxden` gateway (`/api/suite/mcp`),
 * minted by `createSuiteKey` (whose gate is any live app grant) and labelled
 * `OAuth · <client>`. Long-lived, no refresh token: revoking it on the
 * console's MCP page is how a connection ends. The console's own `/api/mcp`
 * and its `cfa_` keys were retired; every code is a gateway code.
 *
 * `grant_type=client_credentials` (RFC 6749 §4.4) is the unattended sign-in,
 * for **agent identities only**. The client must be a confidential machine
 * client made for an agent on that agent's People record (`agent_identity_id`
 * set); it presents its secret by Basic or in the form, and gets a short-lived
 * `cfs_` key (`AGENT_TOKEN_TTL_SECONDS`) carrying the agent's own live grants.
 * A client with no agent (DCR, CIMD, hand-made, a person's) is
 * `unauthorized_client`; a suspended agent or organisation, or an agent with no
 * live grant, is `invalid_grant`. No refresh token: the agent presents its
 * secret again. The `scope` parameter is ignored; the token is always `suite`.
 */
export const dynamic = "force-dynamic";

export const POST = createTokenRoute({
  realm: "codefox-admin",
  oauth: () => mcpOAuth,
  disabled: () => Boolean(env().MCP_DISABLED),
  async mint({ client, userId, code }) {
    const scope = (await codeScope(db, code)) ?? "suite";
    try {
      const token = await issueOAuthSuiteKey(db, { identityId: userId, clientName: clientDisplayName(client) });
      return { accessToken: token, scope };
    } catch (e) {
      // The gate went between Allow and exchange (every app grant for a suite
      // key). The code is already burned, so nothing is left to retry with.
      if (e instanceof McpKeyRefused) {
        throw new OAuthError(
          "invalid_grant",
          e.reason === "no_app_access"
            ? "this account no longer has access to any Codefox app"
            : "this account can no longer hold a console MCP key",
        );
      }
      throw e;
    }
  },
  clientCredentials: {
    oauth: () => mcpOAuth,
    async mint({ client }) {
      const agentId = await agentOfClient(db, client.clientId);
      if (!agentId) {
        throw new OAuthError("unauthorized_client", "this client is not an agent's client_credentials client");
      }
      try {
        const { token, ttlSeconds } = await createAgentTokenKey(db, {
          identityId: agentId,
          clientName: clientDisplayName(client),
        });
        return { accessToken: token, expiresIn: ttlSeconds, scope: "suite" };
      } catch (e) {
        // Suspended agent or org, no live grant, or (should the binding ever
        // point at a person) not an agent: no token, and no detail about which.
        if (e instanceof McpKeyRefused) throw new OAuthError("invalid_grant", "this client cannot be issued a token");
        throw e;
      }
    },
  },
});
