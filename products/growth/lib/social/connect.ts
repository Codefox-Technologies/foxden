import { createHash, createHmac, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { authorizeUrl, hmacSigner, signOAuthState, verifyOAuthState } from "@codefox/shared/integrations/oauth.ts";
import type { Refused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { socialClients } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { allSecrets, openBox, sealBox } from "@/lib/links/secrets";
import { APP_SLOTS, appOf } from "./clients";
import * as linkedinApi from "./networks/linkedin.server";
import { connectFailure, connectRefusal, saveConnection, type AccountRow, type Owner } from "./accounts";
import { openClientSecret, sealClientSecret } from "./box";
import * as mastodonApi from "./networks/mastodon.server";
import { SOCIAL_REFUSE } from "./words";

/**
 * The state is signed (HMAC over `APP_SECRET`), says who started it and for whom, lives 10 minutes, and is checked
 * against the signed-in person at the callback. The PKCE verifier rides in an HttpOnly cookie scoped to the callback,
 * bound to the state by its nonce. The callback never renders the code or the state.
 */

const STATE_LABEL = "growth/social-oauth-state";
export const STATE_TTL_MS = 10 * 60_000;
/** For the callback alone. */
export const PKCE_COOKIE = "growth_social_signin";
export const CALLBACK_PATH = "/api/social/callback/";
/** Never a link's own words. */
export const SAID_COOKIE = "growth_social_said";
export const saidCookie = (sentence: string): string => `${SAID_COOKIE}=${encodeURIComponent(sentence.slice(0, 300))}; Path=/social; Max-Age=60; HttpOnly; SameSite=Lax`;

const signerFor = (secret: string) => hmacSigner(createHmac("sha256", secret).update(STATE_LABEL).digest("hex"));
export const callbackUrl = (signIn: string): string => `${env().BASE_URL}${CALLBACK_PATH}${signIn}`;

export interface StateClaims {
  u: string;
  net: string;
  /** Mastodon's host, or LinkedIn's profiles or pages. */
  s: string;
  o: Owner;
  /** The account a reconnect is for, or null. */
  a: string | null;
  c: string;
  /** The nonce the cookie must carry. */
  n: string;
}

/** Null unless this server signed it in the last 10 minutes. */
export function readState(state: string | null | undefined): StateClaims | null {
  for (const secret of allSecrets()) {
    const claims = verifyOAuthState(state, signerFor(secret), STATE_TTL_MS);
    if (claims) return claims as unknown as StateClaims;
  }
  return null;
}

const b64url = (b: Buffer) => b.toString("base64url");

export interface Started {
  url: string;
  cookie: string;
}

/** Made the first time anyone connects from it. */
async function mastodonClient(db: Db, host: string, version: string): Promise<{ id: string; clientId: string; secret: string }> {
  const [have] = await db.select().from(socialClients).where(and(eq(socialClients.network, "mastodon"), eq(socialClients.scope, host))).limit(1);
  const opened = have?.secretBox ? openClientSecret(have.id, have.secretBox) : null;
  const scopes = mastodonApi.scopesFor(version);
  // A server fixes an app's scopes at registration: one registered with fewer than Growth now asks for is made again.
  const had = Array.isArray(have?.config?.scopes) ? (have!.config.scopes as string[]) : [];
  if (have && opened && scopes.every((sc) => had.includes(sc))) return { id: have.id, clientId: have.clientId, secret: opened };
  const app = await mastodonApi.registerApp(host, { name: HEAD.name, redirectUri: callbackUrl("mastodon"), website: env().BASE_URL, scopes });
  const id = have?.id ?? newId("scl");
  const row = { clientId: app.clientId, secretBox: sealClientSecret(id, app.clientSecret), config: { ...(have?.config ?? {}), scopes }, state: "works" as const, checkedAt: new Date(), setAt: new Date() };
  if (have) await db.update(socialClients).set(row).where(eq(socialClients.id, id));
  else await db.insert(socialClients).values({ id, network: "mastodon", scope: host, madeBy: "growth", ...row }).onConflictDoNothing();
  // Two people starting at once: the one row that won is the one to use.
  const [kept] = await db.select().from(socialClients).where(and(eq(socialClients.network, "mastodon"), eq(socialClients.scope, host))).limit(1);
  return { id: kept!.id, clientId: kept!.clientId, secret: openClientSecret(kept!.id, kept!.secretBox!)! };
}

export async function startMastodon(db: Db, by: User, input: { whose: Owner; server: unknown; accountId?: string | null }): Promise<Refused | Started> {
  const refused = connectRefusal(by, input.whose);
  if (refused) return { error: refused };
  const host = typeof input.server === "string" ? mastodonApi.hostOf(input.server) : null;
  if (!host) return { error: SOCIAL_REFUSE.noServer };
  try {
    const server = await mastodonApi.readServer(host);
    const client = await mastodonClient(db, host, server.version);
    const nonce = b64url(randomBytes(16));
    const pkce = mastodonApi.atLeast(server.version, 4, 3);
    const verifier = pkce ? b64url(randomBytes(32)) : "";
    const claims: Omit<StateClaims, "n"> = { u: by.id, net: "mastodon", s: host, o: input.whose, a: input.accountId ?? null, c: client.id };
    const state = signOAuthState(claims as unknown as Record<string, unknown>, signerFor(allSecrets()[0]!), nonce);
    const url = authorizeUrl({
      endpoint: `https://${host}/oauth/authorize`,
      clientId: client.clientId,
      redirectUri: callbackUrl("mastodon"),
      scopes: mastodonApi.scopesFor(server.version, input.whose),
      state,
      extra: pkce ? { code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256" } : {},
    });
    return { url, cookie: `${nonce}.${verifier}` };
  } catch (err) {
    return connectFailure(err, "Mastodon");
  }
}

/** The state and the cookie are checked against the person. */
export async function finishMastodon(db: Db, by: User, input: { state: string | null; code: string | null; cookie: string | null }): Promise<Refused | { account: AccountRow; reconnected: boolean }> {
  const claims = readState(input.state);
  const [nonce, verifier] = (input.cookie ?? "").split(".");
  if (!claims || claims.net !== "mastodon" || claims.u !== by.id || !nonce || claims.n !== nonce || !input.code) return { error: SOCIAL_REFUSE.signInLost };
  const refused = connectRefusal(by, claims.o);
  if (refused) return { error: refused };
  const [client] = await db.select().from(socialClients).where(eq(socialClients.id, claims.c)).limit(1);
  const secret = client?.secretBox ? openClientSecret(client.id, client.secretBox) : null;
  if (!client || !secret || client.scope !== claims.s) return { error: SOCIAL_REFUSE.signInLost };
  try {
    const server = await mastodonApi.readServer(claims.s);
    const granted = await mastodonApi.exchange(claims.s, { clientId: client.clientId, clientSecret: secret, code: input.code, redirectUri: callbackUrl("mastodon"), verifier: verifier || null, scopes: mastodonApi.scopesFor(server.version, claims.o) });
    const identity = await mastodonApi.identify(claims.s, { token: granted.token }, server);
    // Kept so listening can say when an account needs one more permission.
    return saveConnection(db, by, claims.o, { network: "mastodon", kind: "profile", route: "direct", identity, creds: { token: granted.token, scopes: granted.scopes }, clientId: client.id }, claims.a ?? undefined);
  } catch (err) {
    return connectFailure(err, "Mastodon");
  }
}


/** Sealed to the person, for 10 minutes. */
export const GRANT_COOKIE = "growth_social_grant";
const GRANT_SALT = "growth/social-grant/v1";

export interface PagesGrant {
  u: string;
  net: "linkedin" | "meta";
  c: string;
  exp: number;
  creds: Record<string, unknown>;
  expiresAt: string | null;
  pages: Array<{ id: string; name: string; network: "linkedin" | "facebook" | "instagram"; kind: "page" | "profile"; token?: string; url?: string | null }>;
}

export const sealGrant = (g: PagesGrant): string => sealBox(JSON.stringify(g), { salt: GRANT_SALT, aad: g.u });
export function openGrant(cookie: string | null | undefined, userId: string, now: Date = new Date()): PagesGrant | null {
  if (!cookie) return null;
  const opened = openBox(decodeURIComponent(cookie), { salt: GRANT_SALT, aad: userId });
  if (!opened) return null;
  try {
    const g = JSON.parse(opened) as PagesGrant;
    return g.u === userId && g.exp > now.getTime() ? g : null;
  } catch {
    return null;
  }
}

export type LinkedInScope = "profiles" | "pages";

export async function startLinkedIn(db: Db, by: User, input: { whose: Owner; scope: LinkedInScope; accountId?: string | null }): Promise<Refused | Started> {
  // Pages are the company's; a profile is always its own person's, whatever was chosen.
  const whose: Owner = input.scope === "pages" ? "company" : "own";
  const refused = connectRefusal(by, whose);
  if (refused) return { error: refused };
  const app = await appOf(db, input.scope === "pages" ? APP_SLOTS.linkedinPages : APP_SLOTS.linkedinProfiles);
  if (!app) return { error: `LinkedIn needs its ${input.scope === "pages" ? "app for pages" : "app for profiles"} set up first, on Settings, Connections, by a person who can manage ${HEAD.name}.` };
  const nonce = b64url(randomBytes(16));
  const claims: Omit<StateClaims, "n"> = { u: by.id, net: "linkedin", s: input.scope, o: whose, a: input.accountId ?? null, c: app.id };
  const state = signOAuthState(claims as unknown as Record<string, unknown>, signerFor(allSecrets()[0]!), nonce);
  const scopes = input.scope === "pages" ? [...linkedinApi.PAGE_SCOPES] : [...linkedinApi.PROFILE_SCOPES];
  return { url: authorizeUrl({ endpoint: linkedinApi.AUTHORIZE, clientId: app.clientId, redirectUri: callbackUrl("linkedin"), scopes, state }), cookie: `${nonce}.` };
}

/** A profile is kept at once; pages are handed to the chooser as a sealed grant. */
export async function finishLinkedIn(db: Db, by: User, input: { state: string | null; code: string | null; cookie: string | null }, now: Date = new Date()): Promise<Refused | { account: AccountRow; reconnected: boolean } | { grant: string }> {
  const claims = readState(input.state);
  const [nonce] = (input.cookie ?? "").split(".");
  if (!claims || claims.net !== "linkedin" || claims.u !== by.id || !nonce || claims.n !== nonce || !input.code) return { error: SOCIAL_REFUSE.signInLost };
  const refused = connectRefusal(by, claims.o);
  if (refused) return { error: refused };
  const app = await appOf(db, claims.s === "pages" ? APP_SLOTS.linkedinPages : APP_SLOTS.linkedinProfiles);
  if (!app || app.id !== claims.c) return { error: SOCIAL_REFUSE.signInLost };
  try {
    const { creds, expiresAt } = await linkedinApi.exchange({ clientId: app.clientId, clientSecret: app.secret, code: input.code, redirectUri: callbackUrl("linkedin") });
    if (claims.s !== "pages") {
      const identity = await linkedinApi.identifyProfile(creds, expiresAt);
      return saveConnection(db, by, "own", { network: "linkedin", kind: "profile", route: "direct", identity, creds, clientId: app.id }, claims.a ?? undefined, now);
    }
    const pages = await linkedinApi.managedPages(creds);
    return { grant: sealGrant({ u: by.id, net: "linkedin", c: app.id, exp: now.getTime() + STATE_TTL_MS, creds: creds as unknown as Record<string, unknown>, expiresAt: expiresAt?.toISOString() ?? null, pages: pages.map((p) => ({ id: p.urn, name: p.name, network: "linkedin", kind: "page", url: p.vanity ? `https://www.linkedin.com/company/${p.vanity}/` : null })) }) };
  } catch (err) {
    return connectFailure(err, "LinkedIn");
  }
}

/** Each through this person's grant. */
export async function connectChosenPages(db: Db, by: User, grantCookie: string | null, chosen: readonly string[], now: Date = new Date()): Promise<Refused | { connected: number; refused?: string[] }> {
  const grant = openGrant(grantCookie, by.id, now);
  if (!grant) return { error: SOCIAL_REFUSE.signInLost };
  const refused = connectRefusal(by, "company");
  if (refused) return { error: refused };
  const picked = grant.pages.filter((p) => chosen.includes(p.id));
  if (!picked.length) return { error: "Tick at least one page to connect." };
  let connected = 0;
  const notTaken: string[] = [];
  for (const p of picked) {
    // Never the person's own token.
    const creds = p.token ? { pageToken: p.token } : grant.creds;
    const done = await saveConnection(db, by, "company", { network: p.network, kind: p.kind, route: "direct", identity: { remoteId: p.id, handle: p.name, displayName: p.name, profileUrl: p.url ?? null, tokenExpiresAt: grant.expiresAt ? new Date(grant.expiresAt) : null }, creds, clientId: grant.c }, undefined, now);
    if ("error" in done) notTaken.push(done.error);
    else connected++;
  }
  if (!connected && notTaken.length) return { error: notTaken.join(" ") };
  return notTaken.length ? { connected, refused: notTaken } : { connected };
}

export async function startMeta(db: Db, by: User): Promise<Refused | Started> {
  const refused = connectRefusal(by, "company");
  if (refused) return { error: refused };
  const app = await appOf(db, APP_SLOTS.meta);
  if (!app) return { error: `Facebook and Instagram need the company's Meta app set up first, on Settings, Connections, by a person who can manage ${HEAD.name}.` };
  const { DIALOG } = await import("./networks/meta.server");
  const nonce = b64url(randomBytes(16));
  const claims: Omit<StateClaims, "n"> = { u: by.id, net: "meta", s: "default", o: "company", a: null, c: app.id };
  const state = signOAuthState(claims as unknown as Record<string, unknown>, signerFor(allSecrets()[0]!), nonce);
  const configId = typeof app.config.configId === "string" && app.config.configId ? app.config.configId : null;
  const url = authorizeUrl({ endpoint: DIALOG, clientId: app.clientId, redirectUri: callbackUrl("meta"), scopes: [], state, extra: configId ? { config_id: configId } : {} });
  return { url, cookie: `${nonce}.` };
}

export async function finishMeta(db: Db, by: User, input: { state: string | null; code: string | null; cookie: string | null }, now: Date = new Date()): Promise<Refused | { grant: string }> {
  const claims = readState(input.state);
  const [nonce] = (input.cookie ?? "").split(".");
  if (!claims || claims.net !== "meta" || claims.u !== by.id || !nonce || claims.n !== nonce || !input.code) return { error: SOCIAL_REFUSE.signInLost };
  const refused = connectRefusal(by, "company");
  if (refused) return { error: refused };
  const app = await appOf(db, APP_SLOTS.meta);
  if (!app || app.id !== claims.c) return { error: SOCIAL_REFUSE.signInLost };
  const meta = await import("./networks/meta.server");
  try {
    const userToken = await meta.exchange({ appId: app.clientId, appSecret: app.secret, code: input.code, redirectUri: callbackUrl("meta") });
    const pages = await meta.managedPages(userToken);
    return {
      grant: sealGrant({
        u: by.id,
        net: "meta",
        c: app.id,
        exp: now.getTime() + STATE_TTL_MS,
        creds: { userToken },
        expiresAt: null,
        pages: pages.map((p) => ({ id: p.id, name: p.name, network: p.network, kind: p.network === "facebook" ? "page" : "profile", token: p.token, url: p.url })),
      }),
    };
  } catch (err) {
    return connectFailure(err, "Meta");
  }
}
