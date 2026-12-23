import { createHmac, randomBytes } from "node:crypto";
import { GOOGLE_AUTHORIZE_ENDPOINT, microsoftAuthorizeEndpoint } from "@codefox/shared/integrations/config.ts";
import { gmailProfile, gmailSendRaw } from "@codefox/shared/integrations/google-api.ts";
import { graphMe, graphSendMime } from "@codefox/shared/integrations/graph-api.ts";
import { authorizeUrl, exchangeCode, hmacSigner, signOAuthState, verifyOAuthState, type TokenSet } from "@codefox/shared/integrations/oauth.ts";
import { relayAuthorizeUrl } from "@codefox/shared/integrations/relay.ts";
import { featureScopes, googleScopesFor, microsoftScopesFor } from "@codefox/shared/integrations/scopes.ts";
import { and, eq, isNull } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { outreachMailboxes, outreachTokens, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { allSecrets } from "@/lib/links/secrets";
import { startMailboxSync } from "../engine/sync";
import { MAILBOX_REFUSE, OAUTH_REFUSE } from "../mail-words";
import { connectedNote, keepConnectedMailbox, mailboxAddress, mailboxOwner, outreachMailboxOf, type MailboxView } from "../mailboxes";
import { callbackPath, callOptions, keepTokens, oauthClientFor, PROVIDER_NAME, redirectUriFor, relayRoute, type OutreachOAuthProvider } from "./tokens";

/**
 * The state is signed for this person (HMAC over `APP_SECRET`, 10 minutes), with its nonce in an HttpOnly cookie for
 * the callback alone. The callback checks both, trades the code once, and proves the mailbox before anything is kept:
 * every scope granted, a lasting sign-in, the account's own address on an outreach domain that passes its checks, and
 * a message sent to the owner's own address.
 */

const STATE_LABEL = "growth/outreach-oauth-state";
export const STATE_TTL_MS = 10 * 60_000;
export const NONCE_COOKIE = "growth_outreach_signin";
export const SAID_COOKIE = "growth_outreach_said";
export const saidCookie = (sentence: string): string => `${SAID_COOKIE}=${encodeURIComponent(sentence.slice(0, 300))}; Path=/settings/outreach; Max-Age=60; HttpOnly; SameSite=Lax`;

const signerFor = (secret: string) => hmacSigner(createHmac("sha256", secret).update(STATE_LABEL).digest("hex"));

interface StateClaims {
  u: string;
  o: string;
  p: OutreachOAuthProvider;
  /** The nonce the cookie must carry. */
  n: string;
}

function readState(state: string | null | undefined): StateClaims | null {
  for (const secret of allSecrets()) {
    const claims = verifyOAuthState(state, signerFor(secret), STATE_TTL_MS);
    if (claims) return claims as unknown as StateClaims;
  }
  return null;
}

/** `outreachMailbox`'s scopes and the sign-in's own, nothing else. */
export const consentScopes = (p: OutreachOAuthProvider): string[] => (p === "google" ? googleScopesFor(["outreachMailbox"]) : microsoftScopesFor(["outreachMailbox"]));

export const oauthReady = (p: OutreachOAuthProvider): boolean => oauthClientFor(p) !== null;

export interface Started {
  url: string;
  cookie: string;
  cookiePath: string;
}

/** With a state only this person can finish. */
export async function startOutreachConnect(db: Db, by: User, p: OutreachOAuthProvider, input: { ownerId?: unknown }): Promise<Refused | Started> {
  if (by.kind !== "person") return { error: MAILBOX_REFUSE.provider };
  const client = oauthClientFor(p);
  if (!client) return { error: OAUTH_REFUSE.notSetUp(PROVIDER_NAME[p]) };
  const ownerId = await mailboxOwner(db, by, input.ownerId);
  if (typeof ownerId !== "string") return ownerId;
  const nonce = randomBytes(16).toString("base64url");
  const state = signOAuthState({ u: by.id, o: ownerId, p } as Record<string, unknown>, signerFor(allSecrets()[0]!), nonce);
  const url = authorizeUrl({
    endpoint: p === "google" ? GOOGLE_AUTHORIZE_ENDPOINT : microsoftAuthorizeEndpoint(client.authorizeTenant ?? "organizations"),
    clientId: client.clientId,
    redirectUri: redirectUriFor(p),
    scopes: consentScopes(p),
    state,
    // A consent screen every time, so a lasting sign-in always comes back.
    extra: p === "google" ? { access_type: "offline", prompt: "consent", include_granted_scopes: "false" } : { response_mode: "query", prompt: "consent" },
  });
  return { url: relayAuthorizeUrl(env(), relayRoute(p), url), cookie: nonce, cookiePath: callbackPath(p) };
}

export async function finishOutreachConnect(
  db: Db,
  by: User,
  p: OutreachOAuthProvider,
  input: { state: string | null; code: string | null; error: string | null; cookie: string | null },
): Promise<Refused | MailboxView> {
  const name = PROVIDER_NAME[p];
  const claims = readState(input.state);
  if (!claims || claims.p !== p || claims.u !== by.id || !input.cookie || input.cookie !== claims.n) return { error: OAUTH_REFUSE.lost };
  if (input.error || !input.code) return { error: OAUTH_REFUSE.declined(name) };
  const client = oauthClientFor(p);
  if (!client) return { error: OAUTH_REFUSE.notSetUp(name) };
  // Checked again: a member may have left between the start and the return.
  const ownerId = await mailboxOwner(db, by, claims.o);
  if (typeof ownerId !== "string") return ownerId;

  let tokens: TokenSet;
  try {
    tokens = await exchangeCode(client, input.code);
  } catch (err) {
    return { error: MAILBOX_REFUSE.signIn(err instanceof Error ? err.message : String(err)) };
  }
  const needed = p === "google" ? featureScopes("google", "outreachMailbox") : featureScopes("microsoft", "outreachMailbox");
  // Microsoft answers its scopes' short names, sometimes as full addresses.
  const short = (s: string) => s.toLowerCase().split("/").pop()!;
  const granted = new Set(tokens.grantedScopes.map(short));
  if (!needed.every((s) => granted.has(short(s)))) return { error: OAUTH_REFUSE.scopes(name) };
  const refreshToken = tokens.refreshToken;
  if (!refreshToken) return { error: OAUTH_REFUSE.noRefresh(name) };

  let account: string | null;
  try {
    account = p === "google" ? (await gmailProfile(tokens.accessToken, callOptions())).emailAddress.toLowerCase() : await graphMe(tokens.accessToken, callOptions());
  } catch (err) {
    return { error: MAILBOX_REFUSE.signIn(err instanceof Error ? err.message : String(err)) };
  }
  if (!account) return { error: OAUTH_REFUSE.noAddress(name) };
  const where = await mailboxAddress(db, account);
  if ("error" in where) return where;

  // Connecting a mailbox that is here already replaces its tokens, by its owner or a manager. One paused for its
  // connection and nothing else is active again; one paused for a block or bounces stays paused for a manager's Resume.
  const [existing] = await db.select().from(outreachMailboxes).where(and(eq(outreachMailboxes.address, where.address), isNull(outreachMailboxes.removedAt))).limit(1);
  if (existing) {
    if (existing.provider !== p) return { error: MAILBOX_REFUSE.taken(where.address) };
    if (by.id !== existing.ownerId && !canManage(by)) return { error: MAILBOX_REFUSE.ownerOrManager };
    await db.transaction(async (tx) => {
      await tx.delete(outreachTokens).where(eq(outreachTokens.mailboxId, existing.id));
      await keepTokens(tx, existing.id, p, where.address, { ...tokens, refreshToken });
      if (existing.state === "paused" && existing.pausedReason === "connection") {
        await tx.update(outreachMailboxes).set({ state: "active", pausedReason: null, pausedAt: null, pausedBy: null, syncFailures: 0, syncError: null }).where(eq(outreachMailboxes.id, existing.id));
        await startMailboxSync(tx, existing.id);
      } else if (existing.syncFailures > 0) {
        await tx.update(outreachMailboxes).set({ syncFailures: 0, syncError: null }).where(eq(outreachMailboxes.id, existing.id));
        await startMailboxSync(tx, existing.id);
      }
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.mailbox_changed", targetType: "outreach_mailbox", targetId: existing.id, meta: { via: "screen", what: "connection" } });
    });
    return (await outreachMailboxOf(db, existing.id))!;
  }

  const [owner] = await db.select({ email: users.email }).from(users).where(eq(users.id, ownerId)).limit(1);
  if (!owner?.email) return { error: MAILBOX_REFUSE.ownerNotMember };
  const id = newId("obx");
  const note = connectedNote(where.address, owner.email);
  try {
    if (p === "google") await gmailSendRaw(tokens.accessToken, note, null, callOptions());
    else await graphSendMime(tokens.accessToken, note, callOptions());
  } catch (err) {
    return { error: MAILBOX_REFUSE.signIn(err instanceof Error ? err.message : String(err)) };
  }
  return keepConnectedMailbox(db, by, { id, ...where, ownerId, provider: p, signature: "" }, (tx) => keepTokens(tx, id, p, where.address, { ...tokens, refreshToken }));
}
