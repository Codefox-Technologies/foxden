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
 * Everything the page checked is checked again: a server action is a public endpoint and the hidden fields are
 * whatever the poster wrote. The identity is read from the cookie, the client and redirect URI are validated
 * by the same shared rule, and the gate is asked again. The only redirect targets are a redirect URI
 * registered for that client or this origin's own paths, so this is no open redirector.
 */
export async function decideAuthorization(formData: FormData): Promise<void> {
  const p = readAuthorizeForm(formData);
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
    // The page already refuses a person who fails the gate, so reaching this without it is a hand-posted form, and
    // it gets nothing.
    gate: () => maySuiteConnect(db, identity.identityId),
    // An unknown callback is allowed only with the person's confirmation field (`confirm_redirect`), checked
    // inside `decideShared`.
    trustedOrigins: trustedRedirectOrigins(env().MCP_TRUSTED_REDIRECT_ORIGINS),
  });
  if (outcome.kind === "redirect") redirect(outcome.url);
  redirect(again);
}
