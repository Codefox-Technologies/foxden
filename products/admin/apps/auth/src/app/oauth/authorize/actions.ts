"use server";

import { redirect } from "next/navigation";
import { authorizePath } from "@codefox/shared/mcp/oauth.ts";
import { decideAuthorization as decideShared, readAuthorizeForm } from "@codefox/shared/mcp/oauth-routes.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { maySuiteConnect } from "@/modules/mcp-keys/service";
import { mcpOAuth } from "@/modules/mcp-oauth/instance";
import { resolveConsentScope, trustedRedirectOrigins } from "@/modules/mcp-oauth/service";

/**
 * The consent decision on `/oauth/authorize`.
 *
 * Everything the page checked is checked again here, because a server action
 * is a public endpoint and the form's hidden fields are whatever the poster
 * wrote: the identity is re-read from the cookie (it is the one the code is
 * bound to), the client and redirect URI are re-validated by the same shared
 * rule (`decideAuthorization` in `@codefox/shared/mcp/oauth-routes`), and the
 * gate is re-asked (any live app grant for the suite gateway). The only
 * redirect targets are a redirect URI registered for that client, or this
 * origin's own paths, so a tampered form cannot make this an open redirector.
 */
export async function decideAuthorization(formData: FormData): Promise<void> {
  const p = readAuthorizeForm(formData);
  // Always `suite` (the gateway); carried forward as `scope=suite`.
  const consent = resolveConsentScope({ scope: p.scope });
  const again = authorizePath({
    clientId: p.clientId,
    redirectUri: p.redirectUri,
    codeChallenge: p.codeChallenge,
    scope: consent,
    state: p.state || undefined,
  });

  const identity = await getCurrentIdentity();
  if (!identity) redirect(`/signin?next=${encodeURIComponent(again)}`);

  const outcome = await decideShared(mcpOAuth, formData, {
    userId: identity.identityId,
    scope: consent,
    // Refused here, not at the token endpoint: the page renders the refusal for
    // a person who fails the gate, so reaching this line without it is a
    // hand-posted form, and it gets nothing. The gate is any live app grant.
    gate: () => maySuiteConnect(db, identity.identityId),
    // A callback Codefox does not recognise is allowed only with the person's
    // confirmation field (`confirm_redirect`), checked inside `decideShared`.
    trustedOrigins: trustedRedirectOrigins(env().MCP_TRUSTED_REDIRECT_ORIGINS),
  });
  if (outcome.kind === "redirect") redirect(outcome.url);
  redirect(again);
}
