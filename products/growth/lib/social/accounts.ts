import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { postTargets, socialAccountDays, socialAccounts, users } from "@/lib/db/schema";
import type { SocialAccountKind, SocialNetworkId, SocialRoute } from "@/lib/db/schema/social";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { openCredentials, sealCredentials } from "./box";
import { isSocialError, redact, SocialError } from "./errors";
import { NETWORKS } from "./networks";
import * as blueskyApi from "./networks/bluesky.server";
import * as mastodonApi from "./networks/mastodon.server";
import type { Identity } from "./networks/types";
import * as fake from "./routes/fake";
import { serviceOfAccount, type ServiceId } from "./services";
import { brokenSentence, BY_HAND, MENDED_LINE, PRACTICE_LINE, SOCIAL_REFUSE, type BrokenReason, type Whose } from "./words";

/**
 * Connecting is a person's, on the screen: it hands over a password, a token or a sign-in, which no tool carries. The
 * company's accounts are a manager's, a person's own that person's; a manager may cut a leaver's connection, never
 * post as them. Nothing here answers a credential.
 */

export type AccountRow = typeof socialAccounts.$inferSelect;

const dayWords = (d: Date) => `${d.getUTCDate()} ${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][d.getUTCMonth()]}`;
const DAY_MS = 86_400_000;
export const EXPIRY_WARN_DAYS = 7;

export type AccountState = "connected" | "expiring" | "broken" | "disconnected";

export interface AccountView {
  id: string;
  network: SocialNetworkId;
  networkLabel: string;
  kind: SocialAccountKind;
  route: SocialRoute;
  practice: boolean;
  whose: "company" | "mine" | "someone";
  ownerId: string | null;
  ownerName: string | null;
  handle: string;
  displayName: string;
  profileUrl: string | null;
  server: string | null;
  /** Where it differs from the network's defaults; never a secret. */
  limits: Record<string, unknown>;
  state: AccountState;
  words: string;
  tone: "success" | "warning" | "danger" | "neutral";
  /** What is wrong and what to do, or when it ends; null when all is well. */
  sentence: string | null;
  /** Redacted. */
  said: string | null;
  brokenReason: string | null;
  expiresAt: Date | null;
  connectedByName: string | null;
  connectedAt: Date;
  checkedAt: Date | null;
  /** Whether posts can go to it now. */
  canPost: boolean;
  /** Null: it may, or not known yet. */
  cannotComment: string | null;
  mayUse: boolean;
  mayDisconnect: boolean;
  /** Null for a direct or practice account. */
  service: ServiceId | null;
  /** A Pinterest board, a subreddit; or null. */
  place: string | null;
}

const whoseOf = (row: Pick<AccountRow, "ownerId">, viewer: Pick<User, "id">): AccountView["whose"] => (row.ownerId === null ? "company" : row.ownerId === viewer.id ? "mine" : "someone");

export const mayUseAccount = (viewer: User, row: Pick<AccountRow, "ownerId">): boolean =>
  viewer.kind !== "agent" && (row.ownerId === null ? canManage(viewer) : row.ownerId === viewer.id);
export const mayDisconnectAccount = (viewer: User, row: Pick<AccountRow, "ownerId">): boolean =>
  viewer.kind !== "agent" && (row.ownerId === viewer.id || canManage(viewer));

/** A single check for the whole page. */
export async function accountViews(db: DbOrTx, rows: (AccountRow & { ownerName?: string | null; connectedByName?: string | null })[], viewer: User) {
  const service = rows.some((r) => r.route === "service")
    ? await (await import("./service-accounts")).postingServiceStatus(db) : null;
  const now = new Date();
  return rows.map((row) => {
    const view = viewOf(row, viewer, now);
    if (view.canPost && row.route === "service" && !service?.supports(row)) {
      view.canPost = false;
      view.state = "broken";
      view.words = "Check posting service";
      view.sentence = "Check the key in Settings, Connections and reconnect the account.";
      view.tone = "danger";
    }
    return view;
  });
}

/** Null: it may, or unknown. */
export function cannotCommentOf(row: Pick<AccountRow, "config">): string | null {
  const can = (row.config as { can?: { comment?: boolean; why?: string } }).can;
  return can?.comment === false ? (can.why ?? "This account cannot post comments.") : null;
}

export function viewOf(row: AccountRow & { ownerName?: string | null; connectedByName?: string | null }, viewer: User, now: Date = new Date()): AccountView {
  const network = NETWORKS[row.network];
  const expired = row.state === "connected" && row.tokenExpiresAt !== null && row.tokenExpiresAt <= now;
  const brokenReason = expired ? "expired" : row.brokenReason;
  const ending = row.state === "connected" && row.tokenExpiresAt !== null && row.tokenExpiresAt.getTime() - now.getTime() < EXPIRY_WARN_DAYS * DAY_MS;
  const daysLeft = row.tokenExpiresAt ? Math.max(0, Math.ceil((row.tokenExpiresAt.getTime() - now.getTime()) / DAY_MS)) : 0;
  const state: AccountState = row.state === "disconnected" ? "disconnected" : row.state === "broken" || expired ? "broken" : ending ? "expiring" : "connected";
  const words =
    state === "disconnected" ? "Disconnected" : state === "broken" ? (row.brokenReason === "unreadable" ? "Cannot be read" : "Needs reconnecting") : state === "expiring" ? (daysLeft <= 1 ? "Expires tomorrow" : `Expires in ${daysLeft} days`) : row.route === "manual" ? "Posted by hand" : "Connected";
  const sentence =
    state === "broken"
      ? brokenSentence(brokenReason, network.label, { on: row.brokenAt ? dayWords(row.brokenAt) : undefined, lasts: row.network === "linkedin" ? "60 days" : undefined })
      : state === "expiring"
        ? `${network.label} ends this connection on ${dayWords(row.tokenExpiresAt!)}. Reconnect it before then, or posts for it will not go.`
        : null;
  return {
    id: row.id,
    network: row.network,
    networkLabel: row.network === "other" && typeof row.config.networkName === "string" ? row.config.networkName : network.label,
    kind: row.kind,
    route: row.route,
    // Neither publishes anything.
    practice: row.route === "fake" || (row.route === "service" && row.config.practice === true),
    whose: whoseOf(row, viewer),
    ownerId: row.ownerId,
    ownerName: row.ownerName ?? null,
    handle: row.handle,
    displayName: row.displayName,
    profileUrl: row.profileUrl,
    server: row.server,
    limits: row.limits,
    state,
    words,
    tone: state === "connected" ? "success" : state === "expiring" ? "warning" : state === "broken" ? "danger" : "neutral",
    sentence,
    said: state === "broken" ? row.brokenDetail : null,
    brokenReason,
    expiresAt: row.tokenExpiresAt,
    connectedByName: row.connectedByName ?? null,
    connectedAt: row.connectedAt,
    checkedAt: row.checkedAt,
    canPost: state === "connected" || state === "expiring",
    cannotComment: cannotCommentOf(row),
    mayUse: mayUseAccount(viewer, row),
    mayDisconnect: row.state !== "disconnected" && mayDisconnectAccount(viewer, row),
    service: row.route === "service" ? serviceOfAccount(row) : null,
    place: typeof row.config.place === "string" && row.config.place ? row.config.place : null,
  };
}

const owner = alias(users, "owner");
const connector = alias(users, "connector");
const viewSelect = (dbx: DbOrTx) =>
  dbx
    .select({ a: socialAccounts, ownerName: owner.name, connectedByName: connector.name })
    .from(socialAccounts)
    .leftJoin(owner, eq(owner.id, socialAccounts.ownerId))
    .leftJoin(connector, eq(connector.id, socialAccounts.connectedBy));

/** A person sees the company's and their own; `everyone` (a manager's) adds other people's, so a leaver's connection can be cut. */
export async function listAccounts(dbx: DbOrTx, viewer: User, opts: { whose?: Whose; withDisconnected?: boolean } = {}): Promise<AccountView[]> {
  const whose = opts.whose ?? "everyone";
  const others = whose === "everyone" && canManage(viewer) && viewer.kind !== "agent";
  const who =
    whose === "company" ? isNull(socialAccounts.ownerId) : whose === "mine" ? eq(socialAccounts.ownerId, viewer.id) : others ? sql`true` : or(isNull(socialAccounts.ownerId), eq(socialAccounts.ownerId, viewer.id));
  const rows = await viewSelect(dbx)
    .where(and(who, opts.withDisconnected ? sql`true` : ne(socialAccounts.state, "disconnected")))
    .orderBy(sql`${socialAccounts.ownerId} IS NOT NULL`, socialAccounts.network, socialAccounts.handle, socialAccounts.id);
  return accountViews(dbx, rows.map((r) => ({ ...r.a, ownerName: r.ownerName, connectedByName: r.connectedByName })), viewer);
}

/** One account, as this viewer may see it (another person's own only for a person who can manage Growth), or null. */
export async function getAccount(dbx: DbOrTx, viewer: User, id: string): Promise<AccountView | null> {
  const [r] = await viewSelect(dbx).where(eq(socialAccounts.id, id)).limit(1);
  if (!r) return null;
  if (r.a.ownerId !== null && r.a.ownerId !== viewer.id && !(canManage(viewer) && viewer.kind !== "agent")) return null;
  return (await accountViews(dbx, [{ ...r.a, ownerName: r.ownerName, connectedByName: r.connectedByName }], viewer))[0]!;
}

export async function accountRow(dbx: DbOrTx, id: string): Promise<AccountRow | null> {
  const [row] = await dbx.select().from(socialAccounts).where(eq(socialAccounts.id, id)).limit(1);
  return row ?? null;
}

/** Null when it does not open. */
export function credentialsOf<T extends object>(row: Pick<AccountRow, "id" | "credentialBox">): T | null {
  return row.credentialBox ? openCredentials<T>(row.id, row.credentialBox) : null;
}

export async function saveCredentials(dbx: DbOrTx, accountId: string, creds: object): Promise<void> {
  await dbx.update(socialAccounts).set({ credentialBox: sealCredentials(accountId, creds) }).where(and(eq(socialAccounts.id, accountId), ne(socialAccounts.state, "disconnected")));
}

export type Owner = "company" | "own";

/** Never an agent, never a tool. */
export function connectRefusal(by: User, whose: Owner): string | null {
  if (by.kind === "agent") return SOCIAL_REFUSE.agentConnect;
  if (whose === "company" && !canManage(by)) return SOCIAL_REFUSE.companyConnect;
  return null;
}

/** A failure while connecting, in the words a person reads. */
export function connectFailure(err: unknown, network: string): Refused {
  if (!isSocialError(err)) throw err;
  if (err.kind === "auth") return { error: err.detail.startsWith(network) ? err.detail : `${network} did not accept that sign-in.` };
  if (err.kind === "not_found" || err.kind === "refused") return { error: err.detail };
  if (err.kind === "forbidden") return { error: `${network} refused this connection: ${err.detail}` };
  return { error: `${network} did not answer. Try again in a minute.` };
}

export interface Connection {
  network: SocialNetworkId;
  kind: SocialAccountKind;
  route: SocialRoute;
  identity: Identity;
  creds: object | null;
  clientId?: string | null;
  config?: Record<string, unknown>;
}

const withoutCan = (config: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(config).filter(([k]) => k !== "can"));

/**
 * The same remote account connected again keeps its id, and so its posts. Reconnecting to a different remote account
 * is refused.
 */
export async function saveConnection(db: Db, by: User, whose: Owner, c: Connection, accountId?: string, now: Date = new Date()): Promise<Refused | { account: AccountRow; reconnected: boolean }> {
  const ownerId = whose === "own" ? by.id : null;
  const label = NETWORKS[c.network].label;
  // One Page is connected one way, directly or through the posting service: a post could tick both.
  if (ownerId === null) {
    const key = String((c.route === "service" ? c.config?.platformUserId : c.identity.remoteId) ?? "").replace(/^.*:/, "");
    if (key) {
      const [other] = await db
        .select({ handle: socialAccounts.handle, route: socialAccounts.route })
        .from(socialAccounts)
        .where(and(eq(socialAccounts.network, c.network), isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected"), ne(socialAccounts.route, c.route), sql`regexp_replace(coalesce(${socialAccounts.config}->>'platformUserId', ${socialAccounts.remoteId}), '^.*:', '') = ${key}`))
        .limit(1);
      if (other) return { error: SOCIAL_REFUSE.connectedTwice(other.handle, label, other.route === "service" ? "through the posting service" : "directly") };
    }
  }
  return db.transaction(async (tx) => {
    let existing: AccountRow | null = null;
    if (accountId) {
      existing = await accountRow(tx, accountId);
      if (!existing || existing.network !== c.network || existing.ownerId !== ownerId || existing.state === "disconnected") return { error: SOCIAL_REFUSE.notFound };
      if (existing.remoteId !== c.identity.remoteId) return { error: SOCIAL_REFUSE.differentAccount(label) };
    } else {
      const [live] = await tx
        .select()
        .from(socialAccounts)
        .where(and(eq(socialAccounts.network, c.network), eq(socialAccounts.remoteId, c.identity.remoteId), ownerId ? eq(socialAccounts.ownerId, ownerId) : isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")))
        .for("update")
        .limit(1);
      existing = live ?? null;
    }
    const facts = {
      handle: c.identity.handle,
      displayName: c.identity.displayName,
      profileUrl: c.identity.profileUrl,
      server: c.identity.server ?? null,
      limits: (c.identity.limits ?? {}) as Record<string, unknown>,
      tokenExpiresAt: c.identity.tokenExpiresAt ?? null,
      state: "connected" as const,
      brokenReason: null,
      brokenDetail: null,
      brokenAt: null,
      warnedAt: null,
      checkedAt: now, lastVerifiedAt: now,
      checkFailures: 0,
      route: c.route,
      ...(c.clientId !== undefined ? { clientId: c.clientId } : {}),
      ...(c.config ? { config: c.config } : {}),
    };
    if (existing) {
      const [row] = await tx
        .update(socialAccounts)
        // A reconnect clears what a refusal learnt about first comments. Its config is merged, never replaced: what a person
        // named on it (a board, a subreddit) stays.
        .set({ ...facts, credentialBox: c.creds ? sealCredentials(existing.id, c.creds) : null, connectedBy: by.id, config: c.config ? { ...withoutCan(existing.config), ...c.config } : sql`${socialAccounts.config} - 'can'` })
        .where(eq(socialAccounts.id, existing.id))
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.account_reconnected", targetType: "social_account", targetId: existing.id, meta: { network: c.network } });
      if (existing.state === "broken") await markMended(tx, row!);
      return { account: row!, reconnected: true };
    }
    const id = newId("sac");
    const [row] = await tx
      .insert(socialAccounts)
      .values({ id, network: c.network, kind: c.kind, ownerId, remoteId: c.identity.remoteId, connectedBy: by.id, connectedAt: now, ...facts, credentialBox: c.creds ? sealCredentials(id, c.creds) : null })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.account_connected", targetType: "social_account", targetId: id, meta: { network: c.network, kind: c.kind, whose } });
    return { account: row!, reconnected: false };
  });
}

export async function connectBluesky(db: Db, by: User, input: { whose: Owner; handle: unknown; appPassword: unknown; accountId?: string }): Promise<Refused | { account: AccountRow; reconnected: boolean }> {
  const refused = connectRefusal(by, input.whose);
  if (refused) return { error: refused };
  const handle = typeof input.handle === "string" ? input.handle.trim() : "";
  const password = typeof input.appPassword === "string" ? input.appPassword.trim() : "";
  if (!handle || !password || handle.length > 253 || password.length > 100) return { error: SOCIAL_REFUSE.noHandle };
  let signedIn: Awaited<ReturnType<typeof blueskyApi.signIn>>;
  try {
    signedIn = await blueskyApi.signIn(handle, password);
  } catch (err) {
    return connectFailure(err, "Bluesky");
  }
  return saveConnection(db, by, input.whose, { network: "bluesky", kind: "profile", route: "direct", identity: signedIn.identity, creds: signedIn.creds }, input.accountId);
}

export async function connectMastodonToken(db: Db, by: User, input: { whose: Owner; server: unknown; token: unknown; accountId?: string }): Promise<Refused | { account: AccountRow; reconnected: boolean }> {
  const refused = connectRefusal(by, input.whose);
  if (refused) return { error: refused };
  const host = typeof input.server === "string" ? mastodonApi.hostOf(input.server) : null;
  if (!host) return { error: SOCIAL_REFUSE.noServer };
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token || token.length > 500) return { error: SOCIAL_REFUSE.noToken };
  let identity: Identity;
  try {
    identity = await mastodonApi.identify(host, { token });
  } catch (err) {
    return connectFailure(err, "Mastodon");
  }
  const scopes = input.whose === "company" ? await mastodonApi.tokenScopes(host, { token }) : null;
  return saveConnection(db, by, input.whose, { network: "mastodon", kind: "profile", route: "direct", identity, creds: scopes ? { token, scopes } : { token } }, input.accountId);
}

/** No sign-in, no secret. A person adds it, never an assistant's own account. */
export async function connectByHand(db: Db, by: User, input: { whose: Owner; network: unknown; networkName?: unknown; handle: unknown; profileUrl?: unknown }): Promise<Refused | { account: AccountRow; reconnected: boolean }> {
  if (by.kind === "agent") return { error: SOCIAL_REFUSE.agentConnect };
  if (input.whose === "company" && !canManage(by)) return { error: SOCIAL_REFUSE.companyConnect };
  const network = typeof input.network === "string" && input.network in NETWORKS ? (input.network as SocialNetworkId) : null;
  if (!network) return { error: `Choose the network: ${Object.keys(NETWORKS).join(", ")}.` };
  const name = typeof input.networkName === "string" ? input.networkName.replace(/\s+/g, " ").trim() : "";
  if (network === "other" && (!name || name.length > 60)) return { error: BY_HAND.refuse.name };
  const handle = typeof input.handle === "string" ? input.handle.replace(/\s+/g, " ").trim() : "";
  if (!handle || handle.length > 200) return { error: BY_HAND.refuse.handle };
  const url = typeof input.profileUrl === "string" && /^https:\/\/\S+$/.test(input.profileUrl.trim()) ? input.profileUrl.trim() : null;
  const key = `${network === "other" ? name.toLowerCase() : network}:${handle.toLowerCase().replace(/^@/, "")}`;
  return saveConnection(db, by, input.whose, {
    network,
    kind: NETWORKS[network].kinds[0]!,
    route: "manual",
    // No name of its own: the handle stands for it.
    identity: { remoteId: `by-hand:${key}`, handle, displayName: "", profileUrl: url, tokenExpiresAt: null },
    creds: null,
    config: network === "other" ? { networkName: name } : {},
  });
}

/** Publishes nothing. Only where the practice network is set up. */
export async function connectPractice(
  db: Db,
  by: User,
  input: { whose: Owner; network: SocialNetworkId; kind?: SocialAccountKind; handle: string; displayName?: string; remoteId?: string; server?: string | null; tokenExpiresAt?: Date | null; script?: fake.FakeScript },
): Promise<Refused | { account: AccountRow; reconnected: boolean }> {
  if (!fake.fakeDir()) return { error: SOCIAL_REFUSE.practiceOff };
  const refused = connectRefusal(by, input.whose);
  if (refused) return { error: refused };
  const identity: Identity = {
    remoteId: input.remoteId ?? `practice:${input.network}:${input.handle.replace(/^@/, "")}`,
    handle: input.handle,
    displayName: input.displayName ?? "",
    profileUrl: null,
    server: input.server ?? null,
    tokenExpiresAt: input.tokenExpiresAt ?? null,
  };
  return saveConnection(db, by, input.whose, { network: input.network, kind: input.kind ?? "profile", route: "fake", identity, creds: { practice: true }, config: input.script ? { fake: input.script } : {} });
}

// ---- breaking, checking, disconnecting -----------------------------------------------------------------------------

/** Which reason a failure of an account means; null when it says nothing about the account (a refused post, a blip). */
export function reasonOf(err: SocialError): BrokenReason | null {
  if (err.kind === "auth") return "revoked";
  if (err.kind === "forbidden") return "permission";
  if (err.kind === "not_found") return "gone";
  return null;
}

/** Said once per change of state. The network's words are kept redacted. */
export async function markBroken(dbx: DbOrTx, row: Pick<AccountRow, "id" | "network" | "handle" | "ownerId" | "state" | "brokenReason">, reason: BrokenReason, detail: string | null, now: Date = new Date()): Promise<void> {
  if (row.state === "disconnected" || (row.state === "broken" && row.brokenReason === reason)) return;
  const changed = await dbx
    .update(socialAccounts)
    .set({ state: "broken", brokenReason: reason, brokenDetail: detail ? redact(detail) : null, brokenAt: now })
    .where(and(eq(socialAccounts.id, row.id), ne(socialAccounts.state, "disconnected")))
    .returning({ id: socialAccounts.id });
  if (!changed.length) return;
  await writeAudit(dbx, { actor: { type: "system" }, action: "social.account_broken", targetType: "social_account", targetId: row.id, meta: { network: row.network, reason } });
  const label = NETWORKS[row.network].label;
  const notice = { topic: "trouble" as const, tone: "danger" as const, title: `${label}, ${row.handle}: needs reconnecting`, body: brokenSentence(reason, label), href: "/social/accounts", groupKey: `account:${row.id}` };
  if (row.ownerId) await tellPerson(dbx, row.ownerId, notice);
  else await tellManagers(dbx, notice);
}

/** On the same fold key, so an unread "needs reconnecting" is answered in place. */
async function markMended(dbx: DbOrTx, row: Pick<AccountRow, "id" | "network" | "handle" | "ownerId">): Promise<void> {
  const label = NETWORKS[row.network].label;
  const notice = { topic: "trouble" as const, tone: "success" as const, title: `${label}, ${row.handle}: connected again`, body: MENDED_LINE, href: "/social/accounts", groupKey: `account:${row.id}` };
  if (row.ownerId) await tellPerson(dbx, row.ownerId, notice);
  else await tellManagers(dbx, notice);
}

async function identifyNow(db: Db, row: AccountRow): Promise<Identity> {
  if (row.route === "fake") return fake.identify(row);
  // Holds no sign-in to check.
  if (row.route === "manual") return { remoteId: row.remoteId, handle: row.handle, displayName: row.displayName, profileUrl: row.profileUrl };
  if (row.route === "service") return (await import("./service-accounts")).identifyServiceAccount(db, row);
  const creds = credentialsOf<object>(row);
  if (!creds) throw Object.assign(new SocialError("auth", "The connection's sign-in cannot be read."), { unreadable: true });
  if (row.network === "bluesky") {
    const ctx = { creds: creds as blueskyApi.BlueskyCredentials, save: (c: blueskyApi.BlueskyCredentials) => saveCredentials(db, row.id, c) };
    return blueskyApi.identify(ctx);
  }
  if (row.network === "mastodon") return mastodonApi.identify(row.server ?? "", creds as mastodonApi.MastodonCredentials);
  if (row.network === "linkedin") {
    const { identifyPage, identifyProfile } = await import("./networks/linkedin.server");
    const c = creds as { accessToken: string };
    return row.kind === "page" ? identifyPage(row.remoteId, c, row.tokenExpiresAt) : identifyProfile(c, row.tokenExpiresAt);
  }
  if (row.network === "facebook" || row.network === "instagram") {
    const { identify } = await import("./networks/meta.server");
    const { name } = await identify(row.remoteId, creds as { pageToken: string });
    return { remoteId: row.remoteId, handle: name, displayName: name, profileUrl: row.profileUrl };
  }
  // A network this install does not check yet: nothing is said about the account.
  throw new Error(`${String(row.network)} accounts are not checked yet.`);
}

const SERVER_GONE_AFTER = 3;

/**
 * A blip changes nothing, except that a Mastodon server that has not answered three checks in a row is `server_gone`.
 * A box that no longer opens is `unreadable`, never "not connected".
 */
export async function checkAccount(db: Db, id: string, opts: { by?: User; daily?: boolean; reportTransient?: boolean } = {}, now: Date = new Date()): Promise<Refused | AccountRow> {
  const row = await accountRow(db, id);
  // Another person's own account: a manager may check it on screen, never an assistant of any role.
  if (!row || (opts.by && row.ownerId !== null && row.ownerId !== opts.by.id && !(canManage(opts.by) && opts.by.kind !== "agent"))) return { error: SOCIAL_REFUSE.notFound };
  if (row.state === "disconnected") return { error: SOCIAL_REFUSE.disconnected };
  try {
    const identity = await identifyNow(db, row);
    if (identity.remoteId !== row.remoteId) {
      await markBroken(db, row, "revoked", "It signs in as a different account now.", now);
    } else {
      const mends = row.state === "broken" && row.brokenReason !== "expired" && row.brokenReason !== "owner_left";
      await db
        .update(socialAccounts)
        .set({
          handle: identity.handle,
          displayName: identity.displayName,
          profileUrl: identity.profileUrl,
          ...(identity.limits ? { limits: identity.limits as Record<string, unknown> } : {}),
          checkedAt: now, lastVerifiedAt: now,
          checkFailures: 0,
          // Never an ended grant: that needs a person.
          ...(mends ? { state: "connected" as const, brokenReason: null, brokenDetail: null, brokenAt: null } : {}),
        })
        .where(eq(socialAccounts.id, id));
      if (mends) await markMended(db, { ...row, handle: identity.handle });
    }
  } catch (err) {
    if (!isSocialError(err)) throw err;
    if ((err as { unreadable?: boolean }).unreadable) await markBroken(db, row, "unreadable", null, now);
    // A failure that names its own reason (an account of a service the company has left) is broken with it.
    else if ((err as unknown as { brokenReason?: BrokenReason }).brokenReason) await markBroken(db, row, (err as unknown as { brokenReason: BrokenReason }).brokenReason, err.detail, now);
    else {
      const reason = reasonOf(err);
      if (reason) await markBroken(db, row, reason, err.detail, now);
      else {
        if (opts.reportTransient) return { error: "The network did not answer. Check again later." };
        const [counted] = await db
          .update(socialAccounts)
          .set({ lastVerifiedAt: row.lastVerifiedAt ?? (row.checkFailures ? null : row.checkedAt), checkedAt: now, checkFailures: opts.daily ? sql`${socialAccounts.checkFailures} + 1` : socialAccounts.checkFailures })
          .where(eq(socialAccounts.id, id))
          .returning({ failures: socialAccounts.checkFailures });
        if (row.network === "mastodon" && (counted?.failures ?? 0) >= SERVER_GONE_AFTER) await markBroken(db, row, "server_gone", err.detail, now);
      }
    }
  }
  return (await accountRow(db, id))!;
}

/** Its credentials are deleted; its row stays, so its posts keep saying where they went. */
export async function disconnectAccount(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | AccountRow> {
  const row = await accountRow(db, id);
  if (!row || (row.ownerId !== null && row.ownerId !== by.id && !(canManage(by) && by.kind !== "agent"))) return { error: SOCIAL_REFUSE.notFound };
  if (row.state === "disconnected") return { error: SOCIAL_REFUSE.disconnected };
  if (!mayDisconnectAccount(by, row)) return { error: row.ownerId === null ? SOCIAL_REFUSE.companyConnect : SOCIAL_REFUSE.someoneElse };
  return db.transaction(async (tx) => {
    const [done] = await tx
      .update(socialAccounts)
      .set({ state: "disconnected", credentialBox: null, disconnectedBy: by.id, disconnectedAt: now })
      .where(and(eq(socialAccounts.id, id), ne(socialAccounts.state, "disconnected")))
      .returning();
    if (!done) return { error: SOCIAL_REFUSE.disconnected };
    // Its posts keep their ids and links, never their figures; its daily follower counts go too.
    await tx.delete(socialAccountDays).where(eq(socialAccountDays.accountId, id));
    await tx.update(postTargets).set({ figures: null, figuresReadAt: null, figuresNextAt: null }).where(eq(postTargets.accountId, id));
    // A scheduled post that could only go here is a draft again, its releaser told.
    const { unscheduleOnlyOn } = await import("./queue");
    await unscheduleOnlyOn(tx, { id, label: NETWORKS[row.network as SocialNetworkId]?.label ?? row.network }, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.account_disconnected", targetType: "social_account", targetId: id, meta: { network: row.network, ...(row.ownerId && row.ownerId !== by.id ? { by_manager: true } : {}) } });
    return done;
  });
}

/** `r/` optional; a profile is `u_<name>`. */
const SUBREDDIT = /^(r\/)?[A-Za-z0-9][A-Za-z0-9_]{1,20}$|^u_[A-Za-z0-9_-]{3,20}$/;

export const PLACE_REFUSE = {
  none: "This network takes no board or subreddit.",
  board: "Choose one of the account's boards.",
  subreddit: "Give the subreddit's name, such as woodworking (or u_yourname for your own profile).",
} as const;

/** Drafts to it are checked again; what is scheduled keeps what it froze. */
export async function setAccountPlace(db: Db, by: User, id: string, raw: unknown): Promise<Refused | AccountRow> {
  const row = await accountRow(db, id);
  if (!row || row.state === "disconnected" || (row.ownerId !== null && row.ownerId !== by.id && !canManage(by))) return { error: SOCIAL_REFUSE.notFound };
  if (!mayUseAccount(by, row)) return { error: row.ownerId === null ? SOCIAL_REFUSE.companyConnect : SOCIAL_REFUSE.someoneElse };
  const kind = NETWORKS[row.network].limits.place;
  if (!kind) return { error: PLACE_REFUSE.none };
  const place = (typeof raw === "string" ? raw : "").trim();
  if (place && kind === "subreddit" && !SUBREDDIT.test(place)) return { error: PLACE_REFUSE.subreddit };
  if (place.length > 200) return { error: PLACE_REFUSE.board };
  return db.transaction(async (tx) => {
    const [done] = await tx
      .update(socialAccounts)
      .set({ config: place ? sql`${socialAccounts.config} || ${JSON.stringify({ place: place.replace(/^r\//, "") })}::jsonb` : sql`${socialAccounts.config} - 'place'` })
      .where(eq(socialAccounts.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "social.account_place_set", targetType: "social_account", targetId: id, meta: { network: row.network, set: !!place } });
    return done!;
  });
}

export { PRACTICE_LINE };
