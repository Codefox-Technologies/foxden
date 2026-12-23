import { OAuthError, clientDisplayName } from "@codefox/shared/mcp/oauth.ts";
import { createTokenRoute } from "@codefox/shared/mcp/oauth-routes.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { McpKeyRefused, createAgentTokenKey } from "@/modules/mcp-keys/service";
import { mcpOAuth } from "@/modules/mcp-oauth/instance";
import { agentOfClient, codeScope, issueOAuthSuiteKey } from "@/modules/mcp-oauth/service";

/**
 * Authorization code + PKCE (RFC 6749 §4.1.3, RFC 7636). A public client is identified by client_id alone; a
 * confidential one must also present its secret, by Basic or in the form, and a wrong one is a 401 before the
 * code is touched.
 * The access token is a long-lived `cfs_` key for the gateway, with no refresh token: revoking it ends the
 * connection.
 * `grant_type=client_credentials` (§4.4) is for **agent identities only**: the client must have
 * `agent_identity_id` set, and gets a short-lived `cfs_` key (`AGENT_TOKEN_TTL_SECONDS`) with the agent's own
 * live grants. A client with no agent is `unauthorized_client`; a suspended agent or org, or no live grant, is
 * `invalid_grant`. The `scope` parameter is ignored: always `suite`.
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
      // The person lost every app grant between Allow and exchange. The code is already burned, so there is nothing
      // to retry with.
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
        // Suspended agent or org, no live grant, or not an agent: no token, and no detail about which.
        if (e instanceof McpKeyRefused) throw new OAuthError("invalid_grant", "this client cannot be issued a token");
        throw e;
      }
    },
  },
});
