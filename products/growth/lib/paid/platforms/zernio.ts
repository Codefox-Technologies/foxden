import { HEAD } from "@/lib/brand/head";
import type { AdAccountPlatform } from "@/lib/db/schema";
import { adsRequest, type AdsResponse } from "../http";
import { LIMITS } from "./limits";
import { AdPlatformError, type Account, type AccountCheck, type AdErrorKind, type AdPlatform, type BatchAnswer, type ClickIdKind, type Conn, type ConversionTargetRef, type EventAnswer, type OutEvent, type RemoteAccount, type RemoteTarget, type SpendRow } from "./types";

/**
 * Zernio's Ads API, one key per company, read from docs.zernio.com and not from a live account: where a page prints
 * only field names, the recorded answers are built from them and say so. Every call goes through `../http.ts` to
 * Zernio's own host. A refusal's kind comes from the error body's `code`, never its words, and the key is taken out
 * of its words wherever it was echoed.
 */
export const ZERNIO_API = "https://zernio.com/api/v1";
export const ZERNIO_HOSTS = ["https://zernio.com"] as const;
export const ZERNIO_NAME = "Zernio";

export const ZERNIO_PLATFORM: Readonly<Record<AdAccountPlatform, string>> = { google: "googleads", meta: "metaads", linkedin: "linkedinads", microsoft: "microsoftads" };
const PLATFORM_OF: Readonly<Record<string, AdAccountPlatform>> = Object.fromEntries(Object.entries(ZERNIO_PLATFORM).map(([k, v]) => [v, k as AdAccountPlatform]));

export const ZERNIO_WORDS = {
  keyRefused: "Zernio did not accept the key. Set a new one on Settings, Connections.",
  reconnect: "Zernio says this account needs reconnecting. Reconnect it at Zernio, then press Check now.",
  notSelected: "This ad account is not selected on its connection at Zernio. Select it there, then press Check now.",
  notReached: "Zernio no longer reaches this ad account. Link it again at Zernio, then press Check now.",
  plan: "Zernio says the company's plan there does not include ads. Change the plan at Zernio, then press Check now.",
  noMicrosoftTargets: "Zernio lists no conversion destinations for Microsoft Advertising yet, so conversions cannot go there through it.",
  noProfile: "Zernio's profile for this account is not known here. Connect the account again on Ad accounts.",
  noLimitedDataUse: "Zernio cannot send Meta's Limited Data Use, which Settings, Privacy asks for every Meta list: nobody is added to Meta lists through it while that setting is on.",
} as const;

const keyOf = (c: Conn): string => {
  const key = (c.creds as { key?: unknown }).key;
  if (typeof key !== "string" || !key) throw new AdPlatformError("auth_revoked", ZERNIO_WORDS.keyRefused);
  return key;
};

const authed = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` });
const JSON_BODY = { "content-type": "application/json" } as const;

interface ZernioError {
  error?: string;
  type?: string;
  code?: string;
  param?: string;
  platformError?: { message?: string } | null;
  details?: Record<string, unknown> | null;
}

function errorOf(res: AdsResponse): ZernioError {
  try {
    const body = res.json<ZernioError>();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

/** Trimmed, never the key. */
function wordsOf(e: ZernioError, key: string, fallback: string): string {
  const said = [e.error, e.platformError?.message].filter((s): s is string => typeof s === "string" && s.trim() !== "").join(": ");
  const clean = (said || fallback).split(key).join("[key]").replace(/\s+/g, " ").trim();
  return clean.length > 300 ? `${clean.slice(0, 297)}...` : clean;
}

/**
 * 401 is the key, refused for every account it reaches; everything else is about one ad account behind it. `notFound`
 * says what a 404 means for this call.
 */
export function retryAfterOf(res: AdsResponse): number | null {
  const raw = Object.entries(res.headers).find(([k]) => k.toLowerCase() === "retry-after")?.[1]?.trim();
  if (!raw) return null;
  const seconds = /^\d+$/.test(raw) ? Number(raw) : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : null;
}

/**
 * A refusal as one of the contract's kinds (guides/error-handling): 401 is the key, refused for every account it
 * reaches; everything else is about one ad account behind it. `notFound` says what a 404 means for this call.
 */
export function refusalOf(res: AdsResponse, key: string, notFound: AdErrorKind = "gone"): AdPlatformError {
  const e = errorOf(res);
  const code = (e.code ?? "").toLowerCase();
  const said = (fallback: string) => wordsOf(e, key, fallback);
  if (res.status === 401) return new AdPlatformError("auth_revoked", ZERNIO_WORDS.keyRefused);
  if (res.status === 409 && code === "ads_connection_required") return new AdPlatformError("auth_revoked", ZERNIO_WORDS.reconnect, "account");
  if (code === "custom_audience_terms_not_accepted") return new AdPlatformError("terms", said("The customer list terms are not accepted for this ad account."), "account");
  if (code === "ad_account_not_selected") return new AdPlatformError("forbidden", ZERNIO_WORDS.notSelected, "account");
  if (res.status === 402 || code === "ads_addon_required" || code === "payment_required") return new AdPlatformError("forbidden", ZERNIO_WORDS.plan, "account");
  if (res.status === 403) return new AdPlatformError("forbidden", said("Zernio refused this."), "account");
  if (res.status === 404) return new AdPlatformError(notFound, notFound === "gone" ? said("Zernio has no such list.") : ZERNIO_WORDS.notReached, "account");
  if (res.status === 429) return new AdPlatformError("rate_limited", said("Zernio asked to slow down."), "account", retryAfterOf(res));
  // 409 while the same request is still running at Zernio, and a 5xx (a 503 with its Retry-After): try again later.
  if (res.status === 409 || res.status >= 500) return new AdPlatformError("transient", said(`Zernio answered ${res.status}.`), "account", retryAfterOf(res));
  return new AdPlatformError("invalid", said(`Zernio refused it (${res.status}).`), "account");
}

async function call<T>(key: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, notFound?: AdErrorKind): Promise<{ status: number; body: T }> {
  const res = await adsRequest({
    method,
    url: `${ZERNIO_API}${path}`,
    headers: { ...authed(key), ...(body === undefined ? {} : JSON_BODY) },
    body: body === undefined ? undefined : JSON.stringify(body),
    allow: ZERNIO_HOSTS,
  });
  if (res.status < 200 || res.status >= 300) throw refusalOf(res, key, notFound);
  const text = res.text();
  return { status: res.status, body: (text ? res.json<T>() : ({} as T)) };
}

export async function probeKey(key: string): Promise<{ works: boolean; detail: string | null }> {
  try {
    const res = await adsRequest({ method: "GET", url: `${ZERNIO_API}/accounts?limit=1`, headers: authed(key), allow: ZERNIO_HOSTS });
    if (res.status === 408) throw new AdPlatformError("transient", "The key check timed out.");
    if (res.status < 200 || res.status >= 300) throw refusalOf(res, key);
    if (res.text()) res.json();
    return { works: true, detail: null };
  } catch (err) {
    if (!(err instanceof AdPlatformError) || err.kind === "transient" || err.kind === "rate_limited") throw err;
    return { works: false, detail: err.detail };
  }
}

export interface ZernioIds {
  accountId: string;
  profileId: string | null;
}
export const zernioIdsOf = (a: Pick<Account, "loginId" | "config">): ZernioIds => {
  const kept = (a.config as { zernio?: Partial<ZernioIds> }).zernio ?? {};
  const accountId = kept.accountId ?? a.loginId;
  if (!accountId) throw new AdPlatformError("auth_revoked", ZERNIO_WORDS.notReached, "account");
  return { accountId, profileId: kept.profileId ?? null };
};

interface ListedAccount {
  _id: string;
  platform: string;
  profileId?: string;
  isActive?: boolean;
  needsReconnection?: boolean;
  displayName?: string;
}
interface ListedAdAccount {
  id: string;
  name?: string;
  currency?: string;
  timezoneName?: string;
  timezone?: string;
  selected?: boolean;
}

const MAX_PAGES = 20;
/**
 * Google Ads takes 15 requests a minute per ad account, so a Google run makes at most 12; others share a workspace
 * budget that can be as low as 60 a minute, so 20. The caller runs the rest a minute later: no job ever waits inside
 * itself.
 */
export const SPEND_CALLS_PER_RUN: Readonly<Record<"google" | "other", number>> = { google: 12, other: 20 };

async function adsConnections(key: string): Promise<ListedAccount[]> {
  const out: ListedAccount[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { body } = await call<{ accounts?: ListedAccount[]; pagination?: { pages?: number } }>(key, "GET", `/accounts?category=ads&limit=100&page=${page}`);
    out.push(...(body.accounts ?? []).filter((a) => PLATFORM_OF[a.platform]));
    if (page >= (body.pagination?.pages ?? 1)) break;
  }
  return out;
}

const remoteOf = (platform: AdAccountPlatform, conn: ListedAccount, a: ListedAdAccount): RemoteAccount => ({
  platform,
  remoteId: a.id,
  loginId: conn._id,
  name: a.name || a.id,
  currency: a.currency ?? null,
  timeZone: a.timezoneName ?? a.timezone ?? null,
  config: { zernio: { accountId: conn._id, profileId: conn.profileId ?? null } satisfies ZernioIds },
});

const accountsAndAudiences = {
  id: "zernio" as const,

  /**
   * `inScopeOnly`: the accounts Zernio accepts on its other ads calls. A connection that needs reconnecting there
   * offers none.
   */
  async listAccounts(c: Conn): Promise<RemoteAccount[]> {
    const key = keyOf(c);
    const out: RemoteAccount[] = [];
    for (const conn of await adsConnections(key)) {
      if (conn.isActive === false || conn.needsReconnection) continue;
      let listed: ListedAdAccount[];
      try {
        listed = (await call<{ accounts?: ListedAdAccount[] }>(key, "GET", `/ads/accounts?accountId=${encodeURIComponent(conn._id)}&inScopeOnly=true`)).body.accounts ?? [];
      } catch (err) {
        if (err instanceof AdPlatformError && err.scope === "account" && err.kind !== "transient" && err.kind !== "rate_limited") continue;
        throw err;
      }
      for (const a of listed) if (a.id && a.selected !== false) out.push(remoteOf(PLATFORM_OF[conn.platform]!, conn, a));
    }
    return out;
  },

  /**
   * Listing the account's audiences proves the ads calls work for it. A 409 means its connection needs reconnecting at
   * Zernio; the other accounts the key reaches go on working.
   */
  async checkAccount(c: Conn, a: Account): Promise<AccountCheck> {
    const key = keyOf(c);
    const ids = zernioIdsOf(a);
    const { body } = await call<{ accounts?: ListedAdAccount[] }>(key, "GET", `/ads/accounts?accountId=${encodeURIComponent(ids.accountId)}&adAccountId=${encodeURIComponent(a.remoteId)}`, undefined, "auth_revoked");
    const found = (body.accounts ?? []).find((x) => x.id === a.remoteId);
    if (!found) throw new AdPlatformError("auth_revoked", ZERNIO_WORDS.notReached, "account");
    if (found.selected === false) throw new AdPlatformError("forbidden", ZERNIO_WORDS.notSelected, "account");
    await call(key, "GET", `/ads/audiences?accountId=${encodeURIComponent(ids.accountId)}&adAccountId=${encodeURIComponent(a.remoteId)}`, undefined, "auth_revoked");
    const termsNeeded = LIMITS[a.platform].termsTick && !a.termsTicked;
    return { currency: found.currency ?? null, timeZone: found.timezoneName ?? found.timezone ?? null, state: termsNeeded ? "needs_terms" : "ready", detail: null };
  },

  /**
   * Zernio's create is not idempotent ("never auto-retry"), so a list the account already has under the audience's name
   * is used before one is made, and the caller writes the id only after the answer.
   */
  async ensureList(c: Conn, a: Account, l: { name: string; kind: "people" | "companies"; remoteId: string | null; owner: string }): Promise<{ remoteId: string; made: boolean }> {
    if (l.kind === "companies") throw new AdPlatformError("invalid", "A company list through Zernio is made with its companies (replaceCompanies).", "account");
    const key = keyOf(c);
    const ids = zernioIdsOf(a);
    if (l.remoteId) {
      try {
        await call(key, "GET", `/ads/audiences/${encodeURIComponent(l.remoteId)}`);
        return { remoteId: l.remoteId, made: false };
      } catch (err) {
        if (!(err instanceof AdPlatformError) || err.kind !== "gone") throw err;
      }
    }
    const name = listNameOf(l.name, l.owner);
    const have = await sameName(key, ids, a, "customer_list", name);
    if (have) return { remoteId: have, made: false };
    const { body } = await call<{ audience?: { id?: string } }>(key, "POST", "/ads/audiences", { accountId: ids.accountId, adAccountId: a.remoteId, name, description: DESCRIPTION, type: "customer_list", dataSource: "first_party" });
    if (!body.audience?.id) throw new AdPlatformError("transient", "Zernio made the list but did not say its id.", "account");
    return { remoteId: body.audience.id, made: true };
  },

  /**
   * Zernio passes a 64-hex SHA-256 on as it is, never seeing the address; LinkedIn's names go in plain text. It drops a
   * person in a consent-required region without a granted consent: a second net under Growth's own rule. It says how
   * many rows it could not read, not which.
   */
  async changePeople(c: Conn, a: Account, listId: string, op: "add" | "remove", rows, _now, opts): Promise<BatchAnswer> {
    const key = keyOf(c);
    // Zernio's upload carries no processing option: a Meta list the company asked to send under Limited Data Use takes
    // nobody through it rather than people without the option.
    if (op === "add" && opts?.limitedDataUse) throw new AdPlatformError("invalid", ZERNIO_WORDS.noLimitedDataUse, "account");
    const users = rows.map((r) => ({
      email: r.sent.em,
      ...(r.sent.firstName ? { firstName: r.sent.firstName } : {}),
      ...(r.sent.lastName ? { lastName: r.sent.lastName } : {}),
      ...(op === "add" && r.extra?.region ? { region: r.extra.region } : {}),
      ...(op === "add" && r.extra?.consent ? { consent: { adUserData: r.extra.consent, adPersonalization: r.extra.consent } } : {}),
    }));
    const { body } = await call<{ numReceived?: number; numInvalid?: number }>(key, op === "add" ? "POST" : "DELETE", `/ads/audiences/${encodeURIComponent(listId)}/users`, { users });
    return { accepted: rows.map((r) => r.key), refused: [], unreadable: op === "add" ? Math.max(0, Math.min(rows.length, Number(body.numInvalid ?? 0))) : 0 };
  },

  /**
   * By the id Growth stored, so it needs no proof again: a name changed in the ad manager must not leave its people
   * there. One Zernio no longer has is gone already.
   */
  async emptyOrDeleteList(c: Conn, _a: Account, listId: string): Promise<void> {
    await call(keyOf(c), "DELETE", `/ads/audiences/${encodeURIComponent(listId)}`);
  },

  async listSize(c: Conn, a: Account, listId: string): Promise<{ words: string; value: number | null; building: boolean } | null> {
    const { body } = await call<{ audience?: { status?: string; size?: number | null } | null; platformData?: { status?: string; size?: number | null; approximateCount?: number | null } | null }>(keyOf(c), "GET", `/ads/audiences/${encodeURIComponent(listId)}`);
    const status = String(body.platformData?.status ?? body.audience?.status ?? "").toLowerCase();
    const size = [body.platformData?.size, body.platformData?.approximateCount, body.audience?.size].find((n): n is number => typeof n === "number" && Number.isFinite(n)) ?? null;
    const limits = LIMITS[a.platform];
    if (BUILDING.has(status)) return { words: `Building: ${limits.label} takes ${limits.matchWait} to match`, value: null, building: true };
    if (size === null) return null;
    return { words: `${size.toLocaleString("en-GB")} matched`, value: size, building: false };
  },

  /**
   * Zernio fills a `company_list` when it is made (from `companies`, which it requires), and changes it only by a new
   * full list ("a replace, not a merge"). Companies go in plain text: a company is not a person.
   */
  async replaceCompanies(c: Conn, a: Account, l: { name: string; remoteId: string | null; owner: string }, rows): Promise<{ remoteId: string; made: boolean }> {
    if (a.platform !== "linkedin") throw new AdPlatformError("invalid", "Only LinkedIn takes a company list.", "account");
    const key = keyOf(c);
    const companies = rows.map((r) => ({ ...(r.sent.companyName ? { name: r.sent.companyName } : {}), ...(r.sent.companyEmailDomain ? { domain: r.sent.companyEmailDomain } : {}) }));
    let listId = l.remoteId;
    if (listId) {
      try {
        await call(key, "POST", `/ads/audiences/${encodeURIComponent(listId)}/companies`, { companies });
        return { remoteId: listId, made: false };
      } catch (err) {
        if (!(err instanceof AdPlatformError) || err.kind !== "gone") throw err;
        listId = null;
      }
    }
    const ids = zernioIdsOf(a);
    const name = listNameOf(l.name, l.owner);
    const have = await sameName(key, ids, a, "company_list", name);
    if (have) {
      await call(key, "POST", `/ads/audiences/${encodeURIComponent(have)}/companies`, { companies });
      return { remoteId: have, made: false };
    }
    const { body } = await call<{ audience?: { id?: string } }>(key, "POST", "/ads/audiences", { accountId: ids.accountId, adAccountId: a.remoteId, name, description: DESCRIPTION, type: "company_list", companies });
    if (!body.audience?.id) throw new AdPlatformError("transient", "Zernio made the list but did not say its id.", "account");
    return { remoteId: body.audience.id, made: true };
  },
} satisfies Omit<AdPlatform, "listTargets" | "makeRule" | "sendEvents" | "correctEvent" | "readSpend">;

/** Zernio's names for an event's click ids (`user.clickIds`). */
const ZERNIO_CLICK: Readonly<Record<ClickIdKind, string>> = { gclid: "gclid", gbraid: "gbraid", wbraid: "wbraid", fbc: "fbc", li_fat_id: "li_fat_id", msclkid: "msclkid" };

/** Never an address, only its hash. */
function eventOf(e: OutEvent): Record<string, unknown> {
  const clickIds = Object.fromEntries(Object.entries(e.clickIds).filter(([, v]) => v).map(([k, v]) => [ZERNIO_CLICK[k as ClickIdKind], v]));
  return {
    eventName: e.name,
    eventTime: Math.floor(e.time.getTime() / 1000),
    eventId: e.id,
    ...(e.value !== null && e.currency ? { value: e.value, currency: e.currency } : {}),
    user: { ...(e.emailSha256 ? { emailSha256: e.emailSha256 } : {}), ...(e.country ? { country: e.country } : {}), ...(Object.keys(clickIds).length ? { clickIds } : {}) },
    ...(e.sourceUrl ? { sourceUrl: e.sourceUrl } : {}),
    actionSource: e.actionSource,
    // Only a yes naming the platform is a granted signal; without one none is sent (Zernio reads a missing signal as
    // denied for the EEA, the UK and Switzerland).
    ...(e.consent === "granted" ? { consent: { adUserData: "GRANTED", adPersonalization: "GRANTED" } } : {}),
  };
}

interface SentDestination {
  destinationId?: string;
  eventsSent?: number;
  failures?: Array<{ eventIndex?: number; eventId?: string; message?: string; code?: string }>;
  drops?: Array<{ eventIndex?: number; eventId?: string; reason?: string }>;
  skipped?: Array<{ eventIndex?: number; eventId?: string; code?: string; message?: string }>;
  error?: string | null;
  retrying?: boolean;
}

/** Zernio's reasons for keeping an event back, in words. */
const DROPPED: Readonly<Record<string, string>> = {
  consent_denied: "Zernio kept it back: the person's consent was denied for their region.",
  consent_missing: "Zernio kept it back: no consent signal for a person in a consent-required region.",
  click_expired: "Zernio kept it back: the click is older than the action's window.",
  braid_one_per_click: "Zernio kept it back: Google takes one conversion per app click.",
};

export const zernioPlatform: AdPlatform = {
  ...accountsAndAudiences,
  /**
   * LinkedIn's rules come across every ad account the login reaches, so only this account's are kept. Zernio lists none
   * for Microsoft Advertising.
   */
  async listTargets(c: Conn, a: Account): Promise<RemoteTarget[]> {
    if (a.platform === "microsoft") throw new AdPlatformError("invalid", ZERNIO_WORDS.noMicrosoftTargets, "account");
    const { body } = await call<{ destinations?: Array<{ id?: string; name?: string; type?: string; status?: string; adAccountId?: string }> }>(keyOf(c), "GET", `/ads/conversions/destinations?accountId=${encodeURIComponent(zernioIdsOf(a).accountId)}`);
    return (body.destinations ?? [])
      .filter((d) => d.id && (!d.adAccountId || d.adAccountId === a.remoteId))
      .map((d) => ({ id: d.id!, name: d.name || d.id!, type: d.type ?? null, active: d.status !== "inactive" }));
  },

  async makeRule(c: Conn, a: Account, r: { name: string; type: string }): Promise<RemoteTarget> {
    if (a.platform !== "linkedin") throw new AdPlatformError("invalid", "Only LinkedIn's rules are made here.", "account");
    const ids = zernioIdsOf(a);
    const { body } = await call<{ destination?: { id?: string; name?: string; type?: string; status?: string } }>(keyOf(c), "POST", "/ads/conversions/destinations", { accountId: ids.accountId, adAccountId: a.remoteId, name: r.name, type: r.type, attributionWindowDays: 90 });
    if (!body.destination?.id) throw new AdPlatformError("transient", "Zernio made the rule but did not say its id.", "account");
    return { id: body.destination.id, name: body.destination.name ?? r.name, type: body.destination.type ?? r.type, active: body.destination.status !== "inactive" };
  },

  /**
   * At most 1,000 events, all for one profile, named to that destination alone (`destinations`), so each account gets
   * exactly the events Growth decided it may.
   */
  async sendEvents(c: Conn, a: Account, target: ConversionTargetRef, events: readonly OutEvent[]): Promise<EventAnswer[]> {
    const ids = zernioIdsOf(a);
    if (!ids.profileId) throw new AdPlatformError("invalid", ZERNIO_WORDS.noProfile, "account");
    const { body } = await call<{ destinations?: SentDestination[] }>(keyOf(c), "POST", "/events", {
      profileId: ids.profileId,
      destinations: [{ accountId: ids.accountId, destinationId: target.id }],
      events: events.map(eventOf),
    });
    // Only ever the answer of the place Growth named: none means Zernio did not say, so it is sent again (the place
    // keeps one of each id).
    const d = (body.destinations ?? []).find((x) => x.destinationId === target.id);
    if (!d) return events.map((e) => ({ id: e.id, state: "failed", detail: "Zernio did not say what it did with it." }));
    // A failure naming no event (Google's whole request refused) is every event's.
    const whole = (d.failures ?? []).find((f) => f.eventIndex === undefined && f.eventId === undefined);
    const answers = events.map((e, i): EventAnswer => {
      const at = (list: Array<{ eventIndex?: number; eventId?: string }> | undefined) => list?.find((x) => x.eventIndex === i || x.eventId === e.id);
      // Zernio retrying an event itself: Growth reads it back later (readEvents) and never sends it again.
      const failed = (at(d.failures) ?? whole) as { message?: string } | undefined;
      if (failed) return { id: e.id, state: d.retrying ? "pending" : "refused", detail: (failed.message ?? "Refused.").slice(0, 300) };
      const dropped = at(d.drops) as { reason?: string } | undefined;
      if (dropped) return { id: e.id, state: "dropped", detail: DROPPED[dropped.reason ?? ""] ?? `Zernio kept it back (${dropped.reason ?? "no reason given"}).` };
      // A skip without its own code is a repeat of an id the place already took: it was sent.
      const skipped = at(d.skipped) as { message?: string; code?: string } | undefined;
      if (skipped) return skipped.code ? { id: e.id, state: "dropped", detail: (skipped.message ?? skipped.code).slice(0, 300) } : { id: e.id, state: "sent", detail: null };
      if (d.error && !d.eventsSent) return { id: e.id, state: d.retrying ? "pending" : "refused", detail: d.error.slice(0, 300) };
      return { id: e.id, state: "sent", detail: null };
    });
    // Sent only as many as Zernio says the place accepted (a skipped repeat aside): more than that, and which went is
    // not known, so each is read back rather than counted.
    const counted = answers.filter((a, i) => a.state === "sent" && !(d.skipped ?? []).some((x) => x.eventIndex === i || x.eventId === events[i]!.id));
    if (typeof d.eventsSent === "number" && counted.length > d.eventsSent) for (const a of counted) Object.assign(a, { state: "pending", detail: "Zernio's answer did not say for certain." });
    return answers;
  },

  /**
   * `retrying` is still pending; `failed`: Zernio gave up, so Growth may send it again. An event Zernio does not have
   * was never taken: failed.
   */
  async readEvents(c: Conn, a: Account, target: ConversionTargetRef, eventIds: readonly string[]): Promise<EventAnswer[]> {
    const key = keyOf(c);
    const ids = zernioIdsOf(a);
    if (!ids.profileId) throw new AdPlatformError("invalid", ZERNIO_WORDS.noProfile, "account");
    const out: EventAnswer[] = [];
    for (const id of eventIds) {
      try {
        const { body } = await call<{ deliveries?: Array<{ destinationId?: string; status?: string; error?: string | null; errorCode?: string | null }> }>(key, "GET", `/events/${encodeURIComponent(id)}?profileId=${encodeURIComponent(ids.profileId)}`);
        const d = (body.deliveries ?? []).find((x) => x.destinationId === target.id);
        if (!d) out.push({ id, state: "failed", detail: "Zernio has no delivery of it to this place." });
        else if (d.status === "sent") out.push({ id, state: "sent", detail: null });
        else if (d.status === "retrying") out.push({ id, state: "pending", detail: d.error ? d.error.slice(0, 300) : null });
        else if (d.status === "dropped") out.push({ id, state: "dropped", detail: DROPPED[d.errorCode ?? ""] ?? `Zernio kept it back (${d.errorCode ?? "no reason given"}).` });
        else out.push({ id, state: "failed", detail: (d.error ?? "Zernio could not send it.").slice(0, 300) });
      } catch (err) {
        if (!(err instanceof AdPlatformError) || err.kind !== "gone") throw err;
        out.push({ id, state: "failed", detail: "Zernio does not have it." });
      }
    }
    return out;
  },

  /** Google takes both; the others take no correction. */
  async correctEvent(c: Conn, a: Account, eventId: string, change: { value: number | null; currency: string | null } | "retract"): Promise<"done" | "not_supported"> {
    if (a.platform !== "google") return "not_supported";
    const ids = zernioIdsOf(a);
    if (!ids.profileId) throw new AdPlatformError("invalid", ZERNIO_WORDS.noProfile, "account");
    const path = `/events/${encodeURIComponent(eventId)}?profileId=${encodeURIComponent(ids.profileId)}`;
    try {
      if (change === "retract") await call(keyOf(c), "DELETE", path);
      else await call(keyOf(c), "PATCH", path, { value: change.value, currency: change.currency });
      return "done";
    } catch (err) {
      if (err instanceof AdPlatformError && err.kind === "invalid" && /not_supported/i.test(err.detail)) return "not_supported";
      throw err;
    }
  },

  /**
   * A range reaching further back than Zernio has imported answers 202 with the part it has and `backfillPending`: the
   * caller reads it again later. A slice a run, never a wait inside it: at most `SPEND_CALLS_PER_RUN` calls, campaigns
   * in id order after `opts.after`. A read with campaigns left answers `incomplete` with `next`; a 429 or a passing
   * failure answers the same with the service's Retry-After.
   */
  async readSpend(c: Conn, a: Account, from: string, to: string, _now: Date, opts: { after?: string | null } = {}): Promise<{ rows: SpendRow[]; pendingFrom: string | null; incomplete?: boolean; next?: string | null; retryAfterSeconds?: number | null }> {
    const key = keyOf(c);
    const ids = zernioIdsOf(a);
    const range = `fromDate=${from}&toDate=${to}`;
    let budget = a.platform === "google" ? SPEND_CALLS_PER_RUN.google : SPEND_CALLS_PER_RUN.other;
    const listed: ListedCampaign[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      budget -= 1;
      const { body } = await call<{ campaigns?: ListedCampaign[]; pagination?: { pages?: number } }>(key, "GET", `/ads/campaigns?accountId=${encodeURIComponent(ids.accountId)}&adAccountId=${encodeURIComponent(a.remoteId)}&${range}&includeMetrics=false&limit=100&page=${page}`);
      listed.push(...(body.campaigns ?? []).filter((x) => x.platformCampaignId && (!x.platformAdAccountId || x.platformAdAccountId === a.remoteId)));
      if (page >= (body.pagination?.pages ?? 1)) break;
    }
    // A listing that took the run's whole budget (an account with a thousand campaigns or more) still leaves one
    // campaign read, so each run moves the cursor on rather than queuing itself again where it stood.
    budget = Math.max(budget, 1);
    const campaigns = listed.sort((x, y) => x.platformCampaignId!.localeCompare(y.platformCampaignId!)).filter((x) => !opts.after || x.platformCampaignId! > opts.after);
    const rows: SpendRow[] = [];
    let pending = false;
    let last: string | null = opts.after ?? null;
    const cut = (retryAfterSeconds: number | null) => ({ rows: rows.filter((r) => r.currency), pendingFrom: pending ? from : null, incomplete: true as const, next: last, retryAfterSeconds });
    for (const camp of campaigns) {
      if (budget <= 0) return cut(null);
      budget -= 1;
      let answer: { status: number; body: CampaignAnalytics };
      try {
        // The platform the listing named, as Zernio's analytics take it to tell two platforms' campaign ids apart.
        const which = camp.platform ? `&platform=${encodeURIComponent(camp.platform)}` : "";
        answer = await call<CampaignAnalytics>(key, "GET", `/ads/campaigns/${encodeURIComponent(camp.platformCampaignId!)}/analytics?${range}${which}`);
      } catch (err) {
        // Refused for now: what was read stays, and the rest is read after the service's Retry-After.
        if (err instanceof AdPlatformError && (err.kind === "rate_limited" || err.kind === "transient")) return cut(err.retryAfterSeconds);
        throw err;
      }
      last = camp.platformCampaignId!;
      const { status, body } = answer;
      if (status === 202 || body.backfillPending) pending = true;
      for (const d of body.analytics?.daily ?? []) {
        if (!d.date) continue;
        rows.push({
          campaignRemoteId: camp.platformCampaignId!,
          campaignName: body.campaign?.name ?? camp.campaignName ?? camp.platformCampaignId!,
          status: body.campaign?.status ?? camp.status ?? null,
          day: d.date.slice(0, 10),
          currency: body.campaign?.currency ?? camp.currency ?? (typeof a.config.currency === "string" ? a.config.currency : ""),
          costMicros: microsOf(d.spend),
          impressions: typeof d.impressions === "number" ? d.impressions : null,
          clicks: typeof d.clicks === "number" ? d.clicks : null,
        });
      }
    }
    return { rows: rows.filter((r) => r.currency), pendingFrom: pending ? from : null };
  },
};

/** A decimal amount (Zernio's spend, in the account's currency) as exact millionths: by its digits, never a float product. */
export function microsOf(amount: unknown): bigint {
  const n = typeof amount === "number" ? amount : typeof amount === "string" ? Number(amount) : NaN;
  if (!Number.isFinite(n) || n < 0) return 0n;
  const [whole, frac = ""] = n.toFixed(6).split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0").slice(0, 6));
}

interface ListedCampaign {
  platformCampaignId?: string;
  campaignName?: string;
  status?: string;
  currency?: string;
  platformAdAccountId?: string;
  /** Zernio's own name for the campaign's platform ("facebook", ...), passed back to its analytics. */
  platform?: string;
}
interface CampaignAnalytics {
  backfillPending?: boolean;
  campaign?: { name?: string; status?: string; currency?: string };
  analytics?: { daily?: Array<{ date?: string; spend?: number | string; impressions?: number; clicks?: number }> };
}

const DESCRIPTION = `Kept in step by ${HEAD.name}.`;
const BUILDING = new Set(["pending", "processing", "building", "populating", "in_progress", "updating"]);

/**
 * A list's name at the platform: the audience's name and its id, so a list is found again only by the audience that
 * made it (two audiences of one name, or two servers on one key, never share a list) and is deleted only by it.
 */
export const listNameOf = (name: string, owner: string) => `${name} (${owner})`;

async function sameName(key: string, ids: ZernioIds, a: Account, type: "customer_list" | "company_list", name: string): Promise<string | null> {
  const { body } = await call<{ audiences?: Array<{ id?: string | null; name?: string; type?: string }> }>(key, "GET", `/ads/audiences?accountId=${encodeURIComponent(ids.accountId)}&adAccountId=${encodeURIComponent(a.remoteId)}&type=${type}`);
  return (body.audiences ?? []).find((x) => x.id && x.name === name && (!x.type || x.type === type))?.id ?? null;
}
