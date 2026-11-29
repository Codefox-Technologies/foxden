import { redirect } from "next/navigation";
import { authorizePath, clientDisplayName } from "@codefox/shared/mcp/oauth.ts";
import {
  readAuthzParams,
  validateAuthzRequest,
  type SP,
} from "@codefox/shared/mcp/authorize-request.ts";
import {
  isUnfamiliarMcpRedirectUri,
  redirectDisplayTarget,
} from "@codefox/shared/mcp/redirect-uri.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { AuthShell } from "@/components/auth-shell";
import { Checkbox } from "@brand/react/Choice";
import { env } from "@/config/env";
import { Button } from "@/components/ui";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { ssoLinks } from "@/db/schema";
import { getCurrentIdentity } from "@/lib/session";
import { grantsForIdentity } from "@/modules/grants/service";
import { maySuiteConnect } from "@/modules/mcp-keys/service";
import { signInDoors } from "@/modules/signin/doors";
import { mcpOAuth } from "@/modules/mcp-oauth/instance";
import { resolveConsentScope, trustedRedirectOrigins } from "@/modules/mcp-oauth/service";
import { decideAuthorization } from "./actions";

export const metadata = { title: "Authorize access" };
export const dynamic = "force-dynamic";

/**
 * The consent screen for connecting Claude (or another MCP client) to the
 * `codefox` gateway, the suite's one MCP server: `/oauth/authorize`, the
 * authorization endpoint the RFC 8414 metadata names.
 *
 * The order is the security of the flow, as on `/api/authorize`:
 *
 *  1. **Validate the client and redirect URI before anything else**, and on
 *     failure say so *here* — never redirect to a URI we have not matched.
 *  2. **Then sign-in**, through the IdP path (`isIdentitySignInNext`) with `?next=`.
 *  3. **Then the gate `createSuiteKey` applies** (any live app grant), asked
 *     before the Allow button is drawn, so a person who could not be issued a
 *     key is told so rather than handed a code that fails later.
 *  4. **Say who, what and where**: the client's name (for a CIMD client, the
 *     host that serves its document, which is the only part not
 *     self-asserted), the address the key will belong to, and the host the
 *     code is sent to.
 *
 * **One resource.** Earlier this screen also consented to the console's
 * own `/api/mcp`; that door is closed, and every request is consent to the
 * gateway, carried forward as `scope=suite`.
 */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const p = readAuthzParams(sp);
  const resource = Array.isArray(sp.resource) ? sp.resource[0] : sp.resource;
  const consent = resolveConsentScope({ scope: p.scope, resource });

  const client = await mcpOAuth.getClient(p.clientId);
  const invalid = validateAuthzRequest(p, client);
  if (invalid || !client) {
    return (
      <Refusal title="Can’t authorize this request">
        {invalid ?? "Invalid request."} Start the connection again from your MCP client.
      </Refusal>
    );
  }

  const identity = await getCurrentIdentity();
  const here = authorizePath({
    clientId: p.clientId,
    redirectUri: p.redirectUri,
    codeChallenge: p.codeChallenge,
    scope: consent,
    state: p.state || undefined,
  });
  if (!identity) redirect(`/signin?next=${encodeURIComponent(here)}`);

  return (
    <SuiteConsent
      identityId={identity.identityId}
      email={identity.email}
      clientName={clientDisplayName(client)}
      redirectUri={p.redirectUri}
      here={here}
      hidden={{ ...p, scope: "suite" }}
    />
  );
}

/**
 * The consent for the `codefox` suite gateway: one connection that reaches
 * every app this person holds, as them. Names the apps (their live grants, in
 * each app's own words), the address, and where the code goes.
 */
async function SuiteConsent(props: {
  identityId: string;
  email: string;
  clientName: string;
  redirectUri: string;
  here: string;
  hidden: { clientId: string; redirectUri: string; codeChallenge: string; scope: string; state: string };
}) {
  const switchHref = await switchAccountHref(props.identityId, props.here);
  if (!(await maySuiteConnect(db, props.identityId))) {
    return (
      <Refusal title="This account has no Foxden apps to connect">
        <span className="font-medium text-fg">{props.email}</span> holds no live access to any
        Codefox app, so there is nothing for the connection to reach. Ask an Owner for
        access, or{" "}
        <a href={switchHref} className="underline underline-offset-4">
          use a different account
        </a>
        .
      </Refusal>
    );
  }

  const grants = await grantsForIdentity(db, props.identityId);
  const names = grants.map((g) => SUITE_APPS.find((a) => a.id === g.app)?.name ?? g.app);
  const redirectHost = redirectDisplayTarget(props.redirectUri);
  const unfamiliar = isUnfamiliarMcpRedirectUri(props.redirectUri, trustedRedirectOrigins(env().MCP_TRUSTED_REDIRECT_ORIGINS));

  return (
    <AuthShell>
      <p className="fx-eyebrow mt-9">
        Authorize access
      </p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight text-fg">
        {props.clientName} wants to connect to all your Foxden apps
        {unfamiliar ? <>, sending you back to {redirectHost}</> : null}
      </h1>
      <p className="mt-2.5 text-sm leading-relaxed text-muted-fg">
        One connection, acting as <span className="font-medium text-fg">{props.email}</span> in
        every app you have access to, with exactly the access you have in each, checked by that
        app on every call.
      </p>

      <div className="mt-6 rounded-lg border border-line bg-surface px-4 py-3.5">
        <p className="text-xs text-muted-fg">Reaches</p>
        <p className="mt-1 text-sm text-fg">{names.join(", ")}</p>
        <p className="mt-3 text-xs text-muted-fg">Sends you back to</p>
        <p className="mt-1 font-mono text-sm text-fg">{redirectHost}</p>
      </div>

      {unfamiliar && (
        <div role="alert" className="mt-5 rounded-lg border border-bad/40 bg-bad/10 px-4 py-3.5">
          <p className="text-xs leading-relaxed text-muted-fg">
            Codefox does not recognise <span className="font-mono text-fg">{redirectHost}</span>,
            and the client&apos;s name is chosen by the client itself. Allowing gives whoever
            receives the code access to your Foxden apps as you. Allow only if you started this
            connection from that service yourself.
          </p>
        </div>
      )}

      <div role="note" className="mt-5 rounded-lg border border-line bg-surface-2 px-4 py-3.5">
        <p className="text-xs leading-relaxed text-muted-fg">
          Only allow a connection you started yourself, just now. An app you gain later joins the
          connection by itself; one you lose leaves it. Revoke the connection any time under{" "}
          <a href="/connections" className="text-fg underline underline-offset-4">
            Connect your assistant
          </a>
          .
        </p>
      </div>

      <form action={decideAuthorization} className="mt-6 flex flex-wrap gap-3">
        <input type="hidden" name="client_id" value={props.hidden.clientId} />
        <input type="hidden" name="redirect_uri" value={props.hidden.redirectUri} />
        <input type="hidden" name="code_challenge" value={props.hidden.codeChallenge} />
        <input type="hidden" name="scope" value={props.hidden.scope} />
        <input type="hidden" name="state" value={props.hidden.state} />
        {unfamiliar && (
          <Checkbox
            className="w-full"
            name="confirm_redirect"
            value={redirectHost}
            required
            label={<>I started this connection from {redirectHost}</>}
          />
        )}
        <Button type="submit" name="decision" value="deny" formNoValidate className="flex-1">
          Deny
        </Button>
        <Button type="submit" name="decision" value="allow" variant="primary" className="flex-1">
          Allow access
        </Button>
      </form>

      <p className="mt-8 text-xs leading-relaxed text-faint-fg">
        Not {props.email}?{" "}
        <a href={switchHref} className="underline underline-offset-4 hover:text-muted-fg">
          Use a different account
        </a>
      </p>
    </AuthShell>
  );
}

function Refusal({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <AuthShell>
      <h1 className="mt-9 text-3xl font-semibold tracking-tight text-fg">{title}</h1>
      <div role="alert" className="mt-6 rounded-lg border border-bad/40 bg-bad/10 px-4 py-3.5">
        <p className="text-xs leading-relaxed text-muted-fg">{children}</p>
      </div>
    </AuthShell>
  );
}

/**
 * "Use a different account", at the provider this person signed in with (Google or Microsoft), else whichever is
 * set up; with neither, the sign-in page, where the email link is.
 */
async function switchAccountHref(identityId: string, here: string): Promise<string> {
  const next = `next=${encodeURIComponent(here)}`;
  const { google, entra } = await signInDoors(db);
  const [link] = await db
    .select({ provider: ssoLinks.provider })
    .from(ssoLinks)
    .where(eq(ssoLinks.identityId, identityId))
    .orderBy(desc(ssoLinks.createdAt))
    .limit(1);
  const provider = link?.provider === "entra" && entra ? "entra" : link?.provider === "google" && google ? "google" : google ? "google" : entra ? "entra" : null;
  return provider ? `/api/auth/${provider}/start?switch=1&${next}` : `/signin?${next}`;
}
