import "server-only";
import { botServiceSecret, stackValue } from "../deployment";
import { admitsNewCall, parseHostLoad, roomNow, type HostLoad, type RoomNow } from "./admission";
import { capacityAdvice, recommendBots, type CapacityAdvice } from "./capacity";
import { readHostCapacity, type HostCapacity } from "./host";

/**
 * Several bot-service instances share one bot account, and each new meeting goes to a free one.
 * BOT_SERVICE_URLS (comma-separated) or BOT_SERVICE_URL; with neither, production uses docker-compose.yml's
 * fleet (`STACK_DEFAULTS`).
 */

/** In config order, without trailing slashes. */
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

/** The first instance: the bot's accounts are signed in here and copied to the others. */
export function primaryBotServiceUrl(): string | null {
  return botServiceUrls()[0] ?? null;
}

interface Health {
  url: string;
  free: number;
  /** 0 when unreachable. */
  capacity: number;
  connecting: boolean;
  reachable: boolean;
  /** False once its media stack is broken. */
  healthy: boolean;
  /** Null from a bot too old to report it. */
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
    // Something else on the port could answer /health with 200, and we would dispatch to it. Ours always sends a
    // numeric maxConcurrent and a worker string.
    if (typeof h.maxConcurrent !== "number" || typeof h.worker !== "string") {
      return down;
    }
    const free = Math.max(0, h.maxConcurrent - (h.active ?? 0));
    // Key off `ok`, never the newer `audioOk`: requiring that would read every older instance as unhealthy and
    // drop the whole fleet mid-deploy.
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
 * Most free first. Health matters: a box with a dead PulseAudio reports full capacity because it is broken,
 * and would win every dispatch.
 * `allBusy` means one is up and healthy but none has room, which the person can wait out, not an outage.
 */
export async function pickDispatch(secret?: string): Promise<{ urls: string[]; allBusy: boolean }> {
  const urls = botServiceUrls();
  if (urls.length === 0) return { urls: [], allBusy: false };
  const healths = await Promise.all(urls.map((u) => probe(u, secret)));
  const free = healths
    .filter((h) => h.reachable && h.healthy && !h.connecting && h.free > 0)
    .sort((a, b) => b.free - a.free);
  // A free slot is not room: the host also needs the memory and CPU for one more call.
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

interface FleetInstanceStatus {
  reachable: boolean;
  healthy: boolean;
  connecting: boolean;
  free: number;
  capacity: number;
}

export interface FleetStatus {
  configured: boolean;
  instances: FleetInstanceStatus[];
  totals: {
    instances: number;
    reachable: number;
    freeSlots: number;
    capacity: number;
  };
  /** A suggestion only; nothing acts on it. */
  server: CapacityAdvice & { host: HostCapacity; now: RoomNow | null };
}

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
  // Counted as dispatch counts them. Every shipped bot runs on this server, so the first one's load is the
  // server's.
  const open = healths.filter((h) => h.reachable && h.healthy && !h.connecting);
  const now = roomNow(open.find((h) => h.load !== null)?.load ?? null, open.reduce((n, h) => n + h.free, 0));
  return {
    configured: urls.length > 0,
    instances,
    totals: {
      instances: urls.length,
      reachable: instances.filter((i) => i.reachable && i.healthy).length,
      freeSlots: instances.reduce((n, i) => n + i.free, 0),
      capacity: instances.reduce((n, i) => n + i.capacity, 0),
    },
    server: { ...capacityAdvice(recommendBots(host), urls.length), host, now },
  };
}
