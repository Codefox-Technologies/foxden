import "server-only";
import { botServiceSecret, stackValue } from "../deployment";
import { admitsNewCall, parseHostLoad, type HostLoad } from "./admission";
import { capacityAdvice, recommendBots, type CapacityAdvice } from "./capacity";
import { readHostCapacity, type HostCapacity } from "./host";

/**
 * Bot-service fleet (Option A scaling). Concurrency on one box is capped by
 * transcription CPU, so we scale by running several bot-service instances side
 * by side — all on the same bot Google account — and letting the app hand each
 * new meeting to whichever instance is free.
 *
 * Configure with BOT_SERVICE_URLS (comma-separated). A single BOT_SERVICE_URL
 * still works and behaves exactly as before — a fleet of one. With neither set,
 * production uses docker-compose.yml's four-instance fleet (`STACK_DEFAULTS`).
 */

/** All configured instance base URLs, trailing slash stripped, in config order. */
export function botServiceUrls(): string[] {
  const raw =
    process.env.BOT_SERVICE_URLS?.trim() ||
    process.env.BOT_SERVICE_URL?.trim() ||
    stackValue("BOT_SERVICE_URLS") ||
    "";
  return raw
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

/**
 * The instance the Connect (account sign-in) flow targets. The bot's Google
 * profile is signed in here, then copied to the other instances' volumes, so
 * the whole fleet shares one identity. First configured instance wins.
 */
export function primaryBotServiceUrl(): string | null {
  return botServiceUrls()[0] ?? null;
}

interface Health {
  url: string;
  free: number;
  /** The instance's own concurrency cap (maxConcurrent). 0 when unreachable. */
  capacity: number;
  connecting: boolean;
  reachable: boolean;
  /** The instance's own verdict on itself — false once its media stack is broken. */
  healthy: boolean;
  /** Its host's live load (admission.ts); null from a bot too old to report it. */
  load: HostLoad | null;
}

async function probe(url: string, secret?: string): Promise<Health> {
  const down: Health = {
    url,
    free: 0,
    capacity: 0,
    connecting: false,
    reachable: false,
    healthy: false,
    load: null,
  };
  try {
    const r = await fetch(`${url}/health`, {
      headers: secret ? { "X-Bot-Secret": secret } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return down;
    const h = (await r.json()) as {
      ok?: boolean;
      audioOk?: boolean;
      active?: number;
      maxConcurrent?: number;
      connecting?: boolean;
      worker?: string;
      load?: unknown;
    };
    // Confirm this is actually our bot-service, not some other server that happens
    // to answer /health with 200 (e.g. an unrelated process on the same port). Our
    // /health always reports a numeric maxConcurrent and a worker string; without
    // them we'd otherwise treat a stranger as a free bot and dispatch to it.
    if (typeof h.maxConcurrent !== "number" || typeof h.worker !== "string") {
      return down;
    }
    const free = Math.max(0, h.maxConcurrent - (h.active ?? 0));
    // Key off `ok`, not the newer `audioOk`. bot-service has always sent an `ok`
    // (hardcoded true before it meant anything), so an instance running an older
    // build stays routable through a rollout; keying on a *required* `audioOk`
    // would read every not-yet-deployed instance as unhealthy and drop the entire
    // fleet mid-deploy — the outage this filter exists to prevent.
    return {
      url,
      free,
      capacity: h.maxConcurrent,
      connecting: Boolean(h.connecting),
      reachable: true,
      healthy: h.ok !== false,
      load: parseHostLoad(h.load),
    };
  } catch {
    return down;
  }
}

/**
 * Instances that can take a meeting right now, most-free first. Skips instances
 * that are unreachable, unhealthy, mid Connect (profile is busy signing in),
 * full, or on a host without the memory or CPU for one more call right now
 * (admission.ts). Empty array → nothing free; the caller leaves the meeting
 * scheduled to retry.
 *
 * Health matters most for the instances that look most attractive: a box whose
 * PulseAudio is dead reports full capacity precisely *because* it is broken, so
 * it sorts to the front and wins every dispatch it would then fail.
 */
export async function pickInstances(secret?: string): Promise<string[]> {
  return (await pickDispatch(secret)).urls;
}

/**
 * `pickInstances`, plus why the answer is empty. `allBusy` means at least one
 * instance is up and healthy but none has a free slot — every notetaker is in
 * another meeting (or signing in), or no host has room for another call —
 * which is a capacity limit the user can wait out, not an outage an operator
 * has to fix.
 */
export async function pickDispatch(secret?: string): Promise<{ urls: string[]; allBusy: boolean }> {
  const urls = botServiceUrls();
  if (urls.length === 0) return { urls: [], allBusy: false };
  const healths = await Promise.all(urls.map((u) => probe(u, secret)));
  const free = healths
    .filter((h) => h.reachable && h.healthy && !h.connecting && h.free > 0)
    .sort((a, b) => b.free - a.free);
  // A free slot is not room: its host also has to have the memory and CPU for
  // one more call right now. Held for retry like a full fleet when none does.
  const admitted = free.filter((h) => admitsNewCall(h.load).ok);
  if (free.length > 0 && admitted.length === 0) {
    const verdict = admitsNewCall(free[0]!.load);
    console.warn(`[dispatch] no bot host has room for another call (${verdict.ok ? "" : verdict.reason}); holding it for retry`);
  }
  return {
    urls: admitted.map((h) => h.url),
    allBusy: admitted.length === 0 && healths.some((h) => h.reachable && h.healthy),
  };
}

/** One bot instance's status, as an operator reads it in Settings → System. */
export interface FleetInstanceStatus {
  reachable: boolean;
  healthy: boolean;
  connecting: boolean;
  free: number;
  capacity: number;
}

/** The whole fleet's status, plus the totals the panel leads with. */
export interface FleetStatus {
  /** Whether any bot instance is configured at all (BOT_SERVICE_URL(S) set). */
  configured: boolean;
  instances: FleetInstanceStatus[];
  totals: {
    instances: number;
    reachable: number;
    /** Meetings that could start right now across the fleet. */
    freeSlots: number;
    /** Total concurrent-meeting capacity across reachable instances. */
    capacity: number;
  };
  /**
   * What this box could carry, next to what the fleet is set to (one meeting
   * per configured instance). A suggestion only; nothing acts on it.
   */
  server: CapacityAdvice & { host: HostCapacity };
}

/**
 * Probe every configured bot instance and summarise it for the admin System
 * panel — is the fleet up, and how many meetings could start right now. Read
 * only; the same `/health` probe dispatch already uses, so it reports exactly
 * the state routing sees.
 */
export async function fleetHealth(
  secret = botServiceSecret(),
  host: HostCapacity = readHostCapacity(),
): Promise<FleetStatus> {
  const urls = botServiceUrls();
  const healths = await Promise.all(urls.map((u) => probe(u, secret)));
  const instances: FleetInstanceStatus[] = healths.map((h) => ({
    reachable: h.reachable,
    healthy: h.healthy,
    connecting: h.connecting,
    free: h.free,
    capacity: h.capacity,
  }));
  return {
    configured: urls.length > 0,
    instances,
    totals: {
      instances: urls.length,
      reachable: instances.filter((i) => i.reachable && i.healthy).length,
      freeSlots: instances.reduce((n, i) => n + i.free, 0),
      capacity: instances.reduce((n, i) => n + i.capacity, 0),
    },
    server: { ...capacityAdvice(recommendBots(host), urls.length), host },
  };
}
