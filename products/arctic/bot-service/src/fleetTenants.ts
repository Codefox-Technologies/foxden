import { createHmac } from "node:crypto";
import { join } from "node:path";
import { tryLockSharedAccount } from "./sharedAccountLock.js";
import { secretMatches } from "./util/secret.js";

/**
 * One fleet, many Arctics: each tenant sees and steers only its own bots and recordings.
 * A tenant's key is derived, not listed: `ft1.<tenant>.<maxBots>.<hex HMAC-SHA256(BOT_FLEET_KEY,
 * "ft1.<tenant>.<maxBots>")>`, given to its Arctic as BOT_SERVICE_SECRET. So adding a tenant never restarts
 * the fleet, and the tenant cannot change its plan's bot number. Callbacks are signed with the same key.
 * The fleet's own `BOT_SERVICE_SECRET` is the operator's: it drives the shared sign-ins, and sees only bots
 * made with it.
 */

/** `secret` signs callbacks for the bots it starts. */
export type Caller =
  | { tenant: null; secret: string }
  | { tenant: string; maxBots: number; secret: string };

/** A tenant is a Foxden slug; at most 99 bots at once. */
const TENANT_KEY = /^ft1\.([a-z][a-z0-9-]{1,30}[a-z0-9])\.([1-9][0-9]?)\.[0-9a-f]{64}$/;

export function tenantKey(fleetKey: string, tenant: string, maxBots: number): string {
  const payload = `ft1.${tenant}.${maxBots}`;
  return `${payload}.${createHmac("sha256", fleetKey).update(payload).digest("hex")}`;
}

/**
 * The operator's secret first, then a tenant's key, or null for nobody. With neither set, `allowInsecure`
 * (local development) makes every request the operator's.
 */
export function callerOf(
  header: string | undefined,
  opts: { secret: string; fleetKey: string; allowInsecure: boolean },
): Caller | null {
  if (opts.secret && secretMatches(header, opts.secret)) return { tenant: null, secret: opts.secret };
  const m = opts.fleetKey && header ? TENANT_KEY.exec(header) : null;
  if (m && secretMatches(header, tenantKey(opts.fleetKey, m[1]!, Number(m[2])))) {
    return { tenant: m[1]!, maxBots: Number(m[2]), secret: header! };
  }
  if (!opts.secret && !opts.fleetKey && opts.allowInsecure) return { tenant: null, secret: "" };
  return null;
}

/**
 * The slug comes from the verified key, so a tenant cannot name another tenant's app, or anything inside the
 * box, as a callback.
 */
export function tenantCallbackHost(tenant: string, root: string): string {
  return `meet.${tenant}.${root.toLowerCase()}`;
}

/** https to exactly `host`, on the default port, with no userinfo. */
export function callbackAllowed(url: string, host: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === "https:" && u.hostname === host && u.port === "" && !u.username && !u.password;
}

/** A tenant never reaches another's bot, nor the operator's, nor the operator a tenant's. */
export function owns(caller: Caller, botTenant: string | null | undefined): boolean {
  return caller.tenant === (botTenant ?? null);
}

export function recordingsDirFor(root: string, caller: Caller): string {
  return caller.tenant === null ? root : join(root, "tenants", caller.tenant);
}

/**
 * One shared-volume lease per slot, across the whole fleet. Synchronous, so POST /bots checks and reserves in
 * one tick. A replica that dies holding one frees it when the hold runs out. Null when every slot is held.
 */
export function claimTenantSlot(
  caller: Extract<Caller, { tenant: string }>,
  holdMs: number,
  now = Date.now(),
  /** No hyphen, so names never collide. */
  pool: "tenant" | "sttwhole" | "sttlive" = "tenant",
): string | null {
  for (let i = 0; i < caller.maxBots; i++) {
    const slot = `${pool}-${caller.tenant}-${i}`;
    if (tryLockSharedAccount(slot, holdMs, now)) return slot;
  }
  return null;
}
