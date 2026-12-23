import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { HEAD } from "@/lib/brand/head";
import { tellManagers } from "@/lib/notifications/tell";
import type { Db, DbOrTx } from "@/lib/db/client";
import type { User } from "@/lib/auth/session";
import { socialAccounts, socialPersonPlaces, users } from "@/lib/db/schema";
import { env } from "@/lib/config/env";
import { connectFailure, connectRefusal, markBroken, saveConnection, type Owner } from "./accounts";
import { canManage } from "@/lib/auth/require";
import { APP_SLOTS, appOf, appState, clearApp, CLIENT_REFUSE, setApp, type AppState } from "./clients";
import { isSocialError, SocialError } from "./errors";
import { NETWORKS } from "./networks";
import type { NetworkId } from "./networks/types";
import { fakeDir } from "./routes/fake";
import { PRACTICE_SERVICE_KEY, PRACTICE_SERVICE_OFF, practiceService, practiceServiceOff } from "./routes/practice-service";
import { SERVICE_ROUTES } from "./routes/service";
import type { ServiceAccount, ServiceRoute, ServiceTarget } from "./routes/service-kit";
import { isServiceId, networksOf, personKey, reachOf, SERVICE_IDS, serviceOfAccount, SERVICES, type ServiceId } from "./services";

export { serviceOfAccount };

/**
 * One service at a time. Its key is sealed, write-only, never in a tool's answer, an activity entry or a job.
 * Choosing another stops the old one's accounts, each saying why.
 */

export const SERVICE_REFUSE = {
  noKey: `Accounts through a posting service need the company's service chosen, and its key set, on Settings, Connections, by a person who can manage ${HEAD.name}.`,
  none: "Tick at least one account to add.",
  unknown: `Choose a posting service: ${SERVICE_IDS.join(", ")}.`,
  switching: (from: string, to: string, n: number) => `Choosing ${to} stops the ${n === 1 ? "account" : `${n} accounts`} added through ${from}: ${n === 1 ? "it does" : "they do"} not post until added again from ${to}. Tick "Stop posting through ${from}" to go ahead.`,
  noNetwork: "Choose a network the service reaches.",
  removing: (from: string, n: number) => `Removing ${from} stops the ${n === 1 ? "account" : `${n} accounts`} added through it: ${n === 1 ? "it does" : "they do"} not post until a service is chosen and ${n === 1 ? "it is" : "they are"} added again. Tick "Stop posting through ${from}" to go ahead.`,
} as const;

/**
 * Older installs had only Zernio. `practice`: a practice connection, which goes to the practice service and never to
 * the real one.
 */
export async function chosenService(dbx: DbOrTx): Promise<{ id: ServiceId; key: string; clientId: string; practice: boolean } | null> {
  const app = await appOf(dbx, APP_SLOTS.service);
  if (!app) return null;
  const id = isServiceId(app.config.service) ? app.config.service : isServiceId(app.clientId) ? app.clientId : "zernio";
  return { id, key: app.secret, clientId: app.id, practice: app.config.practice === true };
}

/** Local prerequisite for automatic posts and company reads. Never put the key in a view. */
export async function postingServiceStatus(db: DbOrTx) {
  const [chosen, key] = await Promise.all([chosenService(db), appState(db, APP_SLOTS.service)]);
  const id = chosen?.id;
  const practice = !!chosen?.practice;
  const refused = key.state === "refused";
  const available = !!id && !refused && (!practice || !!fakeDir());
  return {
    id, practice, refused,
    supports: (row: { config: Record<string, unknown> }) => available && id === serviceOfAccount(row) && practice === isPracticeServiceAccount(row),
  };
}

export const isPracticeServiceAccount = (row: { config: Record<string, unknown> }): boolean => row.config.practice === true;

/** A real connection never takes the practice route, and a practice one never reaches a real host. */
export function serviceRouteOf(chosen: { id: ServiceId; practice: boolean }): ServiceRoute {
  const real = SERVICE_ROUTES[chosen.id];
  if (!chosen.practice) return real;
  return fakeDir() ? practiceService(chosen.id, real) : practiceServiceOff(chosen.id, real);
}

/**
 * A practice account never goes out with a real key, and a real one is never "published" into the practice service:
 * each says why.
 */
export function serviceRouteFor(chosen: { id: ServiceId; practice: boolean }, row: { config: Record<string, unknown> }): ServiceRoute {
  const practice = isPracticeServiceAccount(row);
  if (practice !== chosen.practice) throw new ServiceChanged(practiceChangedWords(chosen.id, practice));
  return serviceRouteOf(chosen);
}

export function practiceChangedWords(id: ServiceId, accountPractice: boolean): string {
  const name = SERVICES[id].name;
  return accountPractice
    ? `It was added through the practice ${name}; the company now posts through ${name} with its own key. Add it again from ${name} on Social accounts.`
    : `It was added through ${name} with the company's key; the company's ${name} is a practice one now, which publishes nothing. Set ${name}'s key on Settings, Connections, and it posts again.`;
}

/** Refused where the practice network is not set up, so a real box never has one. */
export async function connectPracticeService(db: Db, by: User, service: ServiceId, now: Date = new Date()): Promise<Refused | AppState> {
  if (by.kind === "agent" || !canManage(by)) return { error: CLIENT_REFUSE.manage };
  if (!fakeDir()) return { error: PRACTICE_SERVICE_OFF };
  const before = await chosenService(db);
  if (before && !before.practice) return { error: `${SERVICES[before.id].name} is connected with the company's own key: a practice service never takes its place.` };
  return setApp(db, by, APP_SLOTS.service, { clientId: service, secret: PRACTICE_SERVICE_KEY, config: { service, practice: true } }, now);
}

export const targetOf = (row: { remoteId: string; network: NetworkId; handle: string; config: Record<string, unknown> }): ServiceTarget => ({ serviceAccountId: String(row.config.serviceAccountId ?? row.remoteId), network: row.network, handle: row.handle, config: row.config });

export function serviceChangedWords(had: ServiceId, now: ServiceId | null): string {
  return now ? `It was added through ${SERVICES[had].name}; the company now posts through ${SERVICES[now].name}. Add it again from ${SERVICES[now].name} on Social accounts.` : `It was added through ${SERVICES[had].name}, and the company has no posting service now. Choose one on Settings, Connections, then add it again.`;
}

async function otherServiceAccounts(dbx: DbOrTx, id: ServiceId | null) {
  const rows = await dbx.select().from(socialAccounts).where(and(eq(socialAccounts.route, "service"), ne(socialAccounts.state, "disconnected")));
  return rows.filter((r) => serviceOfAccount(r) !== id);
}

export async function serviceState(dbx: DbOrTx): Promise<{ chosen: ServiceId | null; app: AppState; accounts: Record<ServiceId, number>; practice: "on" | "off" | null }> {
  const app = await appState(dbx, APP_SLOTS.service);
  const chosen = app.set ? (isServiceId(app.config.service) ? app.config.service : isServiceId(app.clientId) ? app.clientId : "zernio") : null;
  const rows = await dbx.select({ config: socialAccounts.config }).from(socialAccounts).where(and(eq(socialAccounts.route, "service"), ne(socialAccounts.state, "disconnected")));
  const accounts = { upload_post: 0, outstand: 0, zernio: 0 } as Record<ServiceId, number>;
  for (const r of rows) accounts[serviceOfAccount(r)] += 1;
  // And whether this server has the practice network it answers from.
  const practice = chosen && app.config.practice === true ? (fakeDir() ? "on" : "off") : null;
  return { chosen, app, accounts, practice };
}

/**
 * On the screen: it hands over a key. Choosing another stops the old one's accounts, once the person ticked that they
 * want that.
 */
export async function chooseService(db: Db, by: User, input: { service: unknown; key: unknown; stopOld?: boolean }, now: Date = new Date()): Promise<Refused | AppState> {
  // Before anything about the choice: a member never learns how many accounts a switch stops.
  if (by.kind === "agent" || !canManage(by)) return { error: CLIENT_REFUSE.manage };
  if (!isServiceId(input.service)) return { error: SERVICE_REFUSE.unknown };
  const id = input.service;
  const before = await chosenService(db);
  const leaving = before && before.id !== id ? await otherServiceAccounts(db, id) : [];
  if (leaving.length && !input.stopOld) return { error: SERVICE_REFUSE.switching(SERVICES[before!.id].name, SERVICES[id].name, leaving.length) };
  // The old service's key never carries over to a new service.
  const key = before && before.id !== id && (typeof input.key !== "string" || !input.key.trim()) ? { error: `Paste ${SERVICES[id].name}'s API key: ${SERVICES[before.id].name}'s does not work there.` } : null;
  if (key) return key;
  const done = await setApp(db, by, APP_SLOTS.service, { clientId: id, secret: input.key, config: { service: id } }, now);
  if ("error" in done) return done;
  for (const row of leaving) await markBroken(db, row, "service_changed", serviceChangedWords(serviceOfAccount(row), id), now);
  return done;
}

export async function removeService(db: Db, by: User, opts: { stopOld?: boolean } = {}, now: Date = new Date()): Promise<Refused | AppState> {
  if (by.kind === "agent" || !canManage(by)) return { error: CLIENT_REFUSE.manage };
  const before = await chosenService(db);
  // Its accounts stop, so a person ticks that they do.
  const stopping = before ? (await otherServiceAccounts(db, null)).length : 0;
  if (stopping && !opts.stopOld) return { error: SERVICE_REFUSE.removing(SERVICES[before!.id].name, stopping) };
  const done = await clearApp(db, by, APP_SLOTS.service);
  if ("error" in done) return done;
  if (before) for (const row of await otherServiceAccounts(db, null)) await markBroken(db, row, "service_changed", serviceChangedWords(serviceOfAccount(row), null), now);
  return done;
}

/** Why an account at the service cannot be the company's, or null when it can. */
export function notCompanys(a: Pick<ServiceAccount, "network" | "kind" | "name" | "person">): string | null {
  if (a.person) return `${a.name} is in a person's own place at the service: it is theirs, added under their own accounts.`;
  return a.network === "linkedin" && a.kind === "profile" ? `${a.name} is a person's own LinkedIn profile: it cannot be the company's. Its person connects it under their own accounts.` : null;
}

export type ListedServiceAccount = ServiceAccount & { added: boolean; addable: boolean; why: string | null };

const refusalFor = (by: User, whose: Owner): string | null => connectRefusal(by, whose);

/** The company's, or the viewer's own (those in their own place there). */
export async function listServiceAccounts(db: Db, by: User, opts: { whose?: Owner } = {}): Promise<Refused | { service: ServiceId; accounts: ListedServiceAccount[] }> {
  const whose = opts.whose ?? "company";
  const refused = refusalFor(by, whose);
  if (refused) return { error: refused };
  const chosen = await chosenService(db);
  if (!chosen) return { error: SERVICE_REFUSE.noKey };
  try {
    const mine = personKey(by.id);
    const listed = (await serviceRouteOf(chosen).listAccounts(chosen.key)).filter((a) => (whose === "own" ? a.person === mine : a.person === null));
    const have = await db
      .select({ remoteId: socialAccounts.remoteId, network: socialAccounts.network, config: socialAccounts.config })
      .from(socialAccounts)
      .where(and(eq(socialAccounts.route, "service"), whose === "own" ? eq(socialAccounts.ownerId, by.id) : isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")));
    return {
      service: chosen.id,
      accounts: listed.map((a) => {
        const why = whose === "own" ? null : notCompanys(a);
        return { ...a, added: have.some((h) => h.remoteId === a.serviceId && h.network === a.network && serviceOfAccount(h) === chosen.id), addable: why === null, why };
      }),
    };
  } catch (err) {
    if (!isSocialError(err)) throw err;
    return connectFailure(err, SERVICES[chosen.id].name);
  }
}

/**
 * Upload-Post's id embeds the profile's name, and a tool answer names no profile: tools see this one-way stand-in,
 * mapped back on add.
 */
export const opaqueServiceId = (id: string): string => `sva_${createHash("sha256").update(`growth-service-account:${id}`).digest("hex").slice(0, 24)}`;

/** One added already is reconnected, never doubled. */
export async function addServiceAccounts(db: Db, by: User, ids: readonly string[], opts: { whose?: Owner } = {}, now: Date = new Date()): Promise<Refused | { added: number; names: string[] }> {
  const whose = opts.whose ?? "company";
  const listed = await listServiceAccounts(db, by, { whose });
  if ("error" in listed) return listed;
  const picked = listed.accounts.filter((a) => ids.includes(a.serviceId) || ids.includes(opaqueServiceId(a.serviceId)));
  if (!picked.length) return { error: SERVICE_REFUSE.none };
  const blocked = picked.find((a) => !a.addable);
  if (blocked) return { error: blocked.why! };
  const chosen = (await chosenService(db))!;
  const names: string[] = [];
  for (const a of picked) {
    // A network Growth does not post to through the service (Bluesky, Mastodon stay direct) never comes here.
    if (!reachOf(listed.service, a.network)) continue;
    // Moved to this service, keeping its posts.
    const earlier = a.platformUserId ? await movedFrom(db, by, whose, a.network, a.platformUserId, listed.service) : null;
    if (earlier) await db.update(socialAccounts).set({ remoteId: a.serviceId }).where(eq(socialAccounts.id, earlier));
    const done = await saveConnection(
      db,
      by,
      whose,
      {
        network: a.network,
        kind: a.kind,
        route: "service",
        identity: { remoteId: a.serviceId, handle: a.name, displayName: a.name, profileUrl: a.url, tokenExpiresAt: null },
        creds: null,
        clientId: chosen.clientId,
        config: { ...a.config, serviceAccountId: a.serviceId, service: listed.service, ...(a.platformUserId ? { platformUserId: a.platformUserId } : {}) },
      },
      earlier ?? undefined,
      now,
    );
    if ("error" in done) return done;
    names.push(a.name);
  }
  if (whose === "own" && names.length) await notePersonPlace(db, by.id, listed.service);
  return { added: names.length, names };
}

/** By this network's own id. */
async function movedFrom(db: Db, by: User, whose: Owner, network: NetworkId, platformUserId: string, now: ServiceId): Promise<string | null> {
  const rows = await db
    .select({ id: socialAccounts.id, config: socialAccounts.config })
    .from(socialAccounts)
    .where(and(eq(socialAccounts.route, "service"), eq(socialAccounts.network, network), whose === "own" ? eq(socialAccounts.ownerId, by.id) : isNull(socialAccounts.ownerId), ne(socialAccounts.state, "disconnected")));
  return rows.find((r) => serviceOfAccount(r) !== now && r.config.platformUserId === platformUserId)?.id ?? null;
}

export class ServiceChanged extends SocialError {
  /** The check and a publish read it. */
  readonly brokenReason = "service_changed" as const;
  constructor(detail: string) {
    super("auth", detail);
  }
}

export async function identifyServiceAccount(dbx: DbOrTx, row: { remoteId: string; network: NetworkId; handle: string; config: Record<string, unknown>; profileUrl: string | null }) {
  const chosen = await chosenService(dbx);
  const had = serviceOfAccount(row);
  if (!chosen || chosen.id !== had) throw new ServiceChanged(serviceChangedWords(had, chosen?.id ?? null));
  const a = await serviceRouteFor(chosen, row).getAccount(chosen.key, targetOf(row));
  return { remoteId: row.remoteId, handle: a.name, displayName: a.name, profileUrl: a.url ?? row.profileUrl };
}

/** A person's own place there is made the first time. */
export async function serviceConnectLink(db: Db, by: User, input: { whose: Owner; network?: unknown }): Promise<Refused | { url: string; service: ServiceId }> {
  const refused = refusalFor(by, input.whose);
  if (refused) return { error: refused };
  const chosen = await chosenService(db);
  if (!chosen) return { error: SERVICE_REFUSE.noKey };
  const route = serviceRouteOf(chosen);
  const network = typeof input.network === "string" && networksOf(chosen.id).includes(input.network as NetworkId) ? (input.network as NetworkId) : null;
  if (route.connectsOneNetwork && !network) return { error: SERVICE_REFUSE.noNetwork };
  const back = `${env().BASE_URL.replace(/\/$/, "")}/social/accounts?through=service${input.whose === "own" ? "&whose=own" : ""}`;
  try {
    const link = await route.connectLink(chosen.key, { person: input.whose === "own" ? { key: personKey(by.id), name: by.name ?? by.email ?? by.id } : null, network, back });
    if ("error" in link) return link;
    // Kept, so it is cleaned when they leave.
    if (input.whose === "own") await notePersonPlace(db, by.id, chosen.id);
    return { url: link.url, service: chosen.id };
  } catch (err) {
    if (!isSocialError(err)) throw err;
    return connectFailure(err, SERVICES[chosen.id].name);
  }
}

/** Null where the service lists none. */
export async function serviceBoards(db: Db, by: User, accountId: string): Promise<Refused | { boards: Array<{ id: string; name: string }> | null }> {
  const [row] = await db.select().from(socialAccounts).where(eq(socialAccounts.id, accountId)).limit(1);
  if (!row || row.state === "disconnected" || (row.ownerId !== null && row.ownerId !== by.id)) return { error: "No account has that id: list_social_accounts names them." };
  if (row.route !== "service" || row.network !== "pinterest") return { boards: null };
  const chosen = await chosenService(db);
  if (!chosen || chosen.id !== serviceOfAccount(row)) return { error: serviceChangedWords(serviceOfAccount(row), chosen?.id ?? null) };
  if (isPracticeServiceAccount(row) !== chosen.practice) return { error: practiceChangedWords(chosen.id, isPracticeServiceAccount(row)) };
  const route = serviceRouteFor(chosen, row);
  if (!route.boards) return { boards: null };
  try {
    return { boards: await route.boards(chosen.key, targetOf(row)) };
  } catch (err) {
    if (!isSocialError(err)) throw err;
    return connectFailure(err, SERVICES[chosen.id].name);
  }
}

/** So it is cleaned when they leave, at every service they had one. Made again when they come back. */
export async function notePersonPlace(dbx: DbOrTx, userId: string, service: ServiceId): Promise<void> {
  await dbx
    .insert(socialPersonPlaces)
    .values({ userId, service, placeKey: personKey(userId) })
    .onConflictDoUpdate({ target: [socialPersonPlaces.userId, socialPersonPlaces.service], set: { removedAt: null, removal: null, goneSeenAt: null } });
}

/** A second look at least this long after the first, before a leaver's places go. */
export const GONE_LOOK_AGAIN_MS = 7 * 86_400_000;

/** The first time is kept on later looks. */
export async function notePersonGone(dbx: DbOrTx, userId: string, now: Date): Promise<Date> {
  let first = now;
  for (const service of await placesOf(dbx, userId)) {
    const [row] = await dbx
      .insert(socialPersonPlaces)
      .values({ userId, service, placeKey: personKey(userId), goneSeenAt: now })
      .onConflictDoUpdate({ target: [socialPersonPlaces.userId, socialPersonPlaces.service], set: { goneSeenAt: sql`coalesce(${socialPersonPlaces.goneSeenAt}, ${now.toISOString()}::timestamptz)` } })
      .returning({ goneSeenAt: socialPersonPlaces.goneSeenAt });
    if (row?.goneSeenAt && row.goneSeenAt < first) first = row.goneSeenAt;
  }
  return first;
}

/** So a later leaving starts its seven days again. */
export async function letGoPersonGone(dbx: DbOrTx, userId: string): Promise<void> {
  await dbx.update(socialPersonPlaces).set({ goneSeenAt: null }).where(and(eq(socialPersonPlaces.userId, userId), isNotNull(socialPersonPlaces.goneSeenAt)));
}

/** Those kept, and those their own accounts were added from. */
async function placesOf(dbx: DbOrTx, userId: string): Promise<ServiceId[]> {
  const kept = await dbx.select().from(socialPersonPlaces).where(eq(socialPersonPlaces.userId, userId));
  const own = await dbx.select({ config: socialAccounts.config }).from(socialAccounts).where(and(eq(socialAccounts.ownerId, userId), eq(socialAccounts.route, "service")));
  const services = new Set<ServiceId>([...kept.filter((p) => !p.removedAt).map((p) => p.service).filter(isServiceId), ...own.map((r) => serviceOfAccount(r))]);
  for (const done of kept.filter((p) => p.removedAt)) if (isServiceId(done.service)) services.delete(done.service);
  return [...services];
}

/**
 * Once, at every service. Anywhere Growth cannot (a service the company left, no call for it, no answer), the
 * managers are told what to remove there. Kept as done, so a second look does nothing.
 */
export async function removePersonPlaces(db: Db, person: { id: string; name: string }, now: Date = new Date()): Promise<Array<{ service: ServiceId; removal: "removed" | "none" | "by_hand" }>> {
  const chosen = await chosenService(db);
  const place = { key: personKey(person.id), name: person.name };
  const done: Array<{ service: ServiceId; removal: "removed" | "none" | "by_hand" }> = [];
  for (const service of await placesOf(db, person.id)) {
    const name = SERVICES[service].name;
    let said: "removed" | "none" | { byHand: string };
    if (chosen?.id === service) {
      try {
        said = await serviceRouteOf(chosen).removePerson(chosen.key, place);
      } catch (err) {
        if (!isSocialError(err)) throw err;
        said = { byHand: `${name} did not answer when asked to remove ${person.name}'s own place there (${place.key}): remove it in ${name}.` };
      }
    } else {
      said = { byHand: `${name} keeps ${person.name}'s own place there (${place.key}), and the company no longer holds ${name}'s key to remove it: remove it in ${name}.` };
    }
    const removal = typeof said === "object" ? "by_hand" : said;
    await db
      .insert(socialPersonPlaces)
      .values({ userId: person.id, service, placeKey: place.key, removedAt: now, removal })
      .onConflictDoUpdate({ target: [socialPersonPlaces.userId, socialPersonPlaces.service], set: { removedAt: now, removal } });
    await writeAudit(db, { actor: { type: "system" }, action: "social.person_place_removed", targetType: "user", targetId: person.id, meta: { service, removed: removal === "removed", by_hand: removal === "by_hand" } });
    if (typeof said === "object") await tellManagers(db, { topic: "trouble", tone: "warning", title: `Remove ${person.name}'s own accounts at ${name}`, body: `${person.name} has left. ${said.byHand}`, href: "/settings/connections#posting", groupKey: `person-place:${person.id}:${service}` });
    else if (said === "removed") await tellManagers(db, { topic: "trouble", tone: "neutral", title: `${person.name}'s own place at ${name} was removed`, body: `${person.name} has left, and was still gone a week after ${HEAD.name} first saw it. Their own place at ${name} (${place.key}) is deleted there, with the accounts they had connected in it.`, href: "/settings/connections#posting", groupKey: `person-place-removed:${person.id}:${service}` });
    done.push({ service, removal });
  }
  return done;
}

/**
 * The feed names the people who hold a live grant; one that names nobody at all (Admin not answered yet) says
 * nothing. Never a refused access check alone.
 */
export async function adminSaysLeft(dbx: DbOrTx, person: { id: string; email: string }): Promise<boolean> {
  const { peopleRuntime } = await import("@/lib/settings/workspace");
  if (!peopleRuntime.configured()) return false;
  await peopleRuntime.refreshNow();
  if (peopleRuntime.peek(person.email)) return false;
  const others = await dbx.select({ email: users.email }).from(users).where(ne(users.id, person.id));
  return others.some((o) => !!o.email && peopleRuntime.peek(o.email) !== null);
}

export async function peopleWithPlaces(dbx: DbOrTx): Promise<string[]> {
  const kept = await dbx.select({ id: socialPersonPlaces.userId }).from(socialPersonPlaces).where(isNull(socialPersonPlaces.removedAt));
  const own = await dbx.selectDistinct({ id: socialAccounts.ownerId }).from(socialAccounts).where(and(eq(socialAccounts.route, "service"), isNotNull(socialAccounts.ownerId)));
  return [...new Set([...kept.map((k) => k.id), ...own.map((o) => o.id!)])];
}

export async function serviceNetworks(dbx: DbOrTx): Promise<{ service: ServiceId; practice: boolean; networks: Array<{ network: NetworkId; label: string; gap: string | null }> } | null> {
  const chosen = await chosenService(dbx);
  if (!chosen) return null;
  return { service: chosen.id, practice: chosen.practice, networks: networksOf(chosen.id).map((n) => ({ network: n, label: NETWORKS[n].label, gap: reachOf(chosen.id, n)?.gap ?? null })) };
}

