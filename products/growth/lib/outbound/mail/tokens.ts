import { eq } from "drizzle-orm";
import { googleConnectConfig, googleOAuthClient, microsoftConnectConfig, microsoftOAuthClient } from "@codefox/shared/integrations/config.ts";
import { ProviderApiError } from "@codefox/shared/integrations/errors.ts";
import { freshAccessToken, OAuthNeedsReconnectError, refreshAccessToken, revokeGoogleGrant, type OAuthClient, type TokenSet } from "@codefox/shared/integrations/oauth.ts";
import { relayRedirectUri } from "@codefox/shared/integrations/relay.ts";
import { adminConnected, env } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { outreachTokens } from "@/lib/db/schema";
import { openBox, sealBox } from "@/lib/links/secrets";
import { OAUTH_REFUSE } from "../mail-words";
import { pauseMailboxesFor } from "../mailboxes";
import { OutreachMailError } from "./provider";

/**
 * An outreach mailbox's Google or Microsoft sign-in (DESIGN 5.1 `outreach_tokens`, 8.1.2): the suite's one client per
 * provider (`googleConnectConfig`, `microsoftConnectConfig`), returning through Admin's relay where Growth is connected
 * to it, else to Growth's own callback. The access and refresh tokens are sealed together on the mailbox's token row,
 * with the mailbox's id bound in, and never leave this folder. A grant the provider refuses for good marks the row
 * revoked and pauses the mailbox with `connection` (its owner and the managers are told); an outage changes nothing.
 * Every call to Google or Microsoft goes through the shared integrations: nothing here names their addresses.
 */

export type OutreachOAuthProvider = "google" | "microsoft";

export const PROVIDER_NAME: Record<OutreachOAuthProvider, string> = { google: "Google", microsoft: "Microsoft" };

const TOKEN_SALT = "growth/outreach-tokens/v1";
const TOKEN_TIMEOUT_MS = 15_000;

/** The tests' stand-in for the network (recorded answers): every token and API call of this folder reads it. */
let fetchForTests: typeof fetch | undefined;
export function setOutreachProviderFetchForTests(f: typeof fetch | undefined): void {
  fetchForTests = f;
}
const fetchOption = (): { fetch?: typeof fetch } => (fetchForTests ? { fetch: fetchForTests } : {});

/**
 * How long one Gmail or Graph call may take, whole (its retries included): shorter than the engine's claim on a send
 * (`CLAIM_MS` in `../engine/send.ts`, two minutes), so a call that hangs has ended, as in doubt, before the claim lapses
 * and a settling run may look in Sent for the same email (engine review M2).
 */
export const PROVIDER_CALL_MS = 60_000;

/** The options every Gmail and Graph call is given here: the tests' stand-in fetch, and the call's own limit. */
export const callOptions = (): { fetch?: typeof fetch; signal: AbortSignal } => ({ ...fetchOption(), signal: AbortSignal.timeout(PROVIDER_CALL_MS) });

/** Growth's own callback for a provider (used while Growth runs alone; with Admin, the relay's). */
export const callbackPath = (p: OutreachOAuthProvider): string => `/api/outbound/connect/${p}/callback`;
export const relayRoute = (p: OutreachOAuthProvider): "growth.outreach-google" | "growth.outreach-microsoft" => (p === "google" ? "growth.outreach-google" : "growth.outreach-microsoft");

/** The suite's client pair, as the shared config reads it (strings only). */
const providerEnv = () => {
  const e = env();
  return { GOOGLE_CLIENT_ID: e.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: e.GOOGLE_CLIENT_SECRET, ENTRA_CLIENT_ID: e.ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET: e.ENTRA_CLIENT_SECRET, ENTRA_ALLOWED_TENANTS: e.ENTRA_ALLOWED_TENANTS };
};
export const redirectUriFor = (p: OutreachOAuthProvider): string => relayRedirectUri(env(), relayRoute(p), `${env().BASE_URL}${callbackPath(p)}`);

/** The OAuth client for a provider, or null while the suite's client is not set on this server. */
export function oauthClientFor(p: OutreachOAuthProvider): (OAuthClient & { authorizeTenant?: string }) | null {
  const extra = { timeoutMs: TOKEN_TIMEOUT_MS, ...fetchOption() };
  if (p === "google") {
    const config = googleConnectConfig(providerEnv(), redirectUriFor(p));
    return config ? googleOAuthClient(config, extra) : null;
  }
  const config = microsoftConnectConfig(providerEnv(), redirectUriFor(p));
  return config ? { ...microsoftOAuthClient(config, extra), authorizeTenant: config.tenantSegment } : null;
}

interface SealedTokens {
  access: string;
  refresh: string;
}

const seal = (mailboxId: string, t: SealedTokens): string => sealBox(JSON.stringify(t), { salt: TOKEN_SALT, aad: mailboxId });
function open(mailboxId: string, box: string): SealedTokens | null {
  const opened = openBox(box, { salt: TOKEN_SALT, aad: mailboxId });
  if (opened === null) return null;
  try {
    return JSON.parse(opened) as SealedTokens;
  } catch {
    return null;
  }
}

/** Check a saved grant without refreshing it or returning any part of it. */
export function grantAvailable(provider: OutreachOAuthProvider, id: string, sealed: string | null): boolean {
  return !!sealed && !!oauthClientFor(provider) && !!open(id, sealed);
}

/** Keep a mailbox's first sign-in, in the transaction that keeps the mailbox. */
export async function keepTokens(tx: DbOrTx, mailboxId: string, p: OutreachOAuthProvider, accountEmail: string, t: TokenSet & { refreshToken: string }): Promise<void> {
  await tx.insert(outreachTokens).values({
    mailboxId,
    provider: p,
    accountEmail,
    scopes: t.grantedScopes,
    sealed: seal(mailboxId, { access: t.accessToken, refresh: t.refreshToken }),
    expiresAt: new Date(t.tokenExpiry),
  });
}

/**
 * The grant is dead (revoked, a password change, an Entra policy): the row is marked and the mailbox pauses with
 * `connection`, once. Only a fresh consent brings it back.
 */
export async function markRevoked(mailboxId: string, now: Date = new Date()): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [row] = await tx.update(outreachTokens).set({ revokedAt: now, updatedAt: now }).where(eq(outreachTokens.mailboxId, mailboxId)).returning({ mailboxId: outreachTokens.mailboxId });
    if (row) await pauseMailboxesFor(tx, { mailboxId }, "connection", now);
  });
}

/**
 * Ends a removed mailbox's Google grant at Google (review L3), through the shared integrations, so the grant does not
 * stay live on the account. Best effort, after the row is gone: an outage leaves only the grant, which the person can
 * end on their Google account. Microsoft has no per-grant revoke, so its grant ends when its refresh token is unused.
 *
 * Never while Foxden Admin is connected: every app then uses the suite's one Google client, and Google ends a grant for
 * the whole client, so Fennec and Arctic would lose the same person's mail and calendar. Swift's own copy is deleted.
 */
export async function revokeDroppedGrant(mailboxId: string, row: { provider: OutreachOAuthProvider; sealed: string }): Promise<boolean> {
  if (row.provider !== "google" || adminConnected()) return false;
  const tokens = open(mailboxId, row.sealed);
  if (!tokens) return false;
  return revokeGoogleGrant(tokens.refresh, { timeoutMs: TOKEN_TIMEOUT_MS, ...fetchOption() });
}

/** A usable access token for a mailbox: the stored one while it lives, else a refresh kept at once. */
export async function accessTokenFor(mailboxId: string): Promise<string> {
  const [row] = await getDb().select().from(outreachTokens).where(eq(outreachTokens.mailboxId, mailboxId)).limit(1);
  if (!row || row.revokedAt) throw new OutreachMailError("login", OAUTH_REFUSE.reconnect);
  const tokens = open(mailboxId, row.sealed);
  if (!tokens) throw new OutreachMailError("setup", OAUTH_REFUSE.reconnect);
  const client = oauthClientFor(row.provider);
  if (!client) throw new OutreachMailError("setup", OAUTH_REFUSE.notSetUp(PROVIDER_NAME[row.provider]));
  try {
    return await freshAccessToken(
      (refreshToken) => refreshAccessToken(client, refreshToken),
      { accessToken: tokens.access, tokenExpiry: row.expiresAt?.toISOString() ?? null, refreshToken: tokens.refresh, needsReconnect: false },
      {
        async saveRefreshed(next) {
          await getDb()
            .update(outreachTokens)
            .set({ sealed: seal(mailboxId, { access: next.accessToken, refresh: next.refreshToken ?? tokens.refresh }), expiresAt: new Date(next.tokenExpiry), updatedAt: new Date() })
            .where(eq(outreachTokens.mailboxId, mailboxId));
        },
        markNeedsReconnect: () => markRevoked(mailboxId),
      },
    );
  } catch (err) {
    if (err instanceof OAuthNeedsReconnectError) throw new OutreachMailError("login", OAUTH_REFUSE.reconnect);
    throw new OutreachMailError("unreachable", err instanceof Error ? err.message : String(err));
  }
}

/** The providers' own recipient refusals: Graph's `ErrorInvalidRecipients`, Gmail's "Invalid To header". */
const recipientRefused = (err: ProviderApiError): boolean =>
  err.provider === "microsoft" ? err.reason === "ErrorInvalidRecipients" : /"message"\s*:\s*"Invalid To header"/i.test(err.message);

/**
 * A shared provider call's failure in the engine's vocabulary (`./provider.ts`). An access token refused mid-call (a
 * 401) is forgotten, so the next call refreshes, and that refresh decides whether the grant is dead (then the mailbox
 * pauses); nothing was handed over. `sending` marks a send, where an answer that never came may still have been taken.
 */
export async function providerFailure(mailboxId: string, err: unknown, sending: boolean): Promise<OutreachMailError> {
  if (err instanceof OutreachMailError) return err;
  if (!(err instanceof ProviderApiError)) return new OutreachMailError(sending ? "unclear" : "unreachable", err instanceof Error ? err.message : String(err));
  switch (err.kind) {
    case "auth_revoked":
      await getDb().update(outreachTokens).set({ expiresAt: new Date(0), updatedAt: new Date() }).where(eq(outreachTokens.mailboxId, mailboxId));
      return new OutreachMailError("unreachable", err.message, String(err.status));
    case "rate_limited":
      return new OutreachMailError("rate", err.message, String(err.status));
    case "forbidden":
      return new OutreachMailError("blocked", err.message, String(err.status));
    case "invalid":
      // Only the provider's own word that the recipient is bad stops the person and lists the address. Anything else
      // (our From header, our MIME) is a fault of ours, and suppresses nobody.
      return new OutreachMailError(recipientRefused(err) ? "recipient" : "setup", err.message, String(err.status));
    case "not_found":
      return new OutreachMailError("setup", err.message, String(err.status));
    default:
      return new OutreachMailError(sending ? "unclear" : "unreachable", err.message, err.status ? String(err.status) : null);
  }
}
