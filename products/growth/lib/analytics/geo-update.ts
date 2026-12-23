import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { OutboundBlockedError, pinnedGet, resolveOutboundAddresses } from "@codefox/shared/net/outbound.ts";
import { and, eq, isNull } from "drizzle-orm";
import { Reader, type CountryResponse } from "mmdb-lib";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { analyticsSettings, trackedSites } from "@/lib/db/schema";
import { enqueueChainOnBoot, enqueueJob, enqueueNextRun } from "@/lib/jobs/service";
import { PRACTICE_INSTALL_WORDS, practiceGuardOn } from "@/lib/practice-guard/guard";
import { geoDir, GEO_FILES } from "./geo";
import { getAnalyticsSettings } from "./settings";
import { ANALYTICS_REFUSE, GEO_TROUBLE } from "./words";
import { HEAD } from "@/lib/brand/head";

/**
 * DB-IP's free country file (its city file while a site reads regions), fetched at run time through the suite's
 * outbound guard, never by a build. Checked and swapped in atomically, the one before kept; anything else keeps the
 * old file and records the trouble.
 */

export const GEO_LIMITS = {
  country: { gz: 32 * 1024 * 1024, raw: 60 * 1024 * 1024 },
  city: { gz: 200 * 1024 * 1024, raw: 400 * 1024 * 1024 },
  timeoutMs: 180_000,
  redirects: 3,
} as const;

/**
 * Legacy allocations no file can doubt: a file must place at least two of the three as listed, and every one in some
 * country.
 */
export const GEO_CHECKS = [
  { address: "8.8.8.8", country: "US" },
  { address: "129.67.1.1", country: "GB" },
  { address: "129.132.1.1", country: "CH" },
] as const;

const DBIP = "https://download.db-ip.com/free";
type Kind = keyof typeof GEO_FILES;
const NAME = { country: "dbip-country-lite", city: "dbip-city-lite" } as const;

const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const monthBefore = (d: Date) => monthOf(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)));

class GeoTrouble extends Error {}

/** A redirect is followed only to an address that passes the guard too. */
async function fetchFile(url: URL, maxBytes: number): Promise<{ status: number; body: Buffer }> {
  const practice = Boolean(env().GEO_SOURCE_URL);
  let at = url;
  for (let hop = 0; hop <= GEO_LIMITS.redirects; hop++) {
    const [address] = await resolveOutboundAddresses(at.toString(), {
      subject: "country file",
      requireHttps: !practice,
      refuseNonPublicHostnames: !practice,
      allowPrivate: practice,
    });
    const res = await pinnedGet({ url: at, address: address!.address, headers: { "user-agent": `${HEAD.name} country file` }, timeoutMs: GEO_LIMITS.timeoutMs, timeoutLabel: "The country file", maxBytes: maxBytes + 1 });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      at = new URL(res.headers.location, at);
      continue;
    }
    return { status: res.status, body: res.body };
  }
  throw new GeoTrouble(GEO_TROUBLE.redirects);
}

export function checkGeoFile(kind: Kind, gz: Buffer): Buffer {
  const limits = GEO_LIMITS[kind];
  if (gz.length > limits.gz) throw new GeoTrouble(GEO_TROUBLE.tooLarge);
  let raw: Buffer;
  try {
    raw = gunzipSync(gz, { maxOutputLength: limits.raw });
  } catch {
    throw new GeoTrouble(GEO_TROUBLE.notGzip);
  }
  let reader: Reader<CountryResponse>;
  try {
    reader = new Reader<CountryResponse>(raw);
  } catch {
    throw new GeoTrouble(GEO_TROUBLE.notMmdb);
  }
  if (!new RegExp(kind === "country" ? "country" : "city", "i").test(reader.metadata.databaseType)) throw new GeoTrouble(GEO_TROUBLE.wrongKind);
  let right = 0;
  for (const c of GEO_CHECKS) {
    let iso = "";
    try {
      iso = reader.get(c.address)?.country?.iso_code ?? "";
    } catch {
      iso = "";
    }
    if (!/^[A-Z]{2}$/.test(iso)) throw new GeoTrouble(GEO_TROUBLE.places);
    if (iso === c.country) right += 1;
  }
  if (right < 2) throw new GeoTrouble(GEO_TROUBLE.places);
  return raw;
}

async function swapIn(kind: Kind, raw: Buffer): Promise<void> {
  const dir = geoDir();
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, GEO_FILES[kind]);
  const before = `${file}.before`;
  const next = `${file}.next`;
  await writeFile(next, raw);
  await rm(before, { force: true });
  await rename(file, before).catch(() => {});
  await rename(next, file);
}

async function fetchKind(kind: Kind, now: Date): Promise<string> {
  const base = (env().GEO_SOURCE_URL ?? DBIP).replace(/\/+$/, "");
  for (const month of [monthOf(now), monthBefore(now)]) {
    const url = new URL(`${base}/${NAME[kind]}-${month}.mmdb.gz`);
    const res = await fetchFile(url, GEO_LIMITS[kind].gz).catch((err: unknown) => {
      if (err instanceof GeoTrouble) throw err;
      throw new GeoTrouble(err instanceof OutboundBlockedError ? GEO_TROUBLE.blocked : GEO_TROUBLE.noAnswer);
    });
    if (res.status === 404) continue;
    if (res.status !== 200) throw new GeoTrouble(GEO_TROUBLE.status(res.status));
    await swapIn(kind, checkGeoFile(kind, res.body));
    return month;
  }
  throw new GeoTrouble(GEO_TROUBLE.notUp);
}

async function regionsAsked(db: Db): Promise<boolean> {
  const [row] = await db.select({ id: trackedSites.id }).from(trackedSites).where(and(isNull(trackedSites.archivedAt), eq(trackedSites.regions, true))).limit(1);
  return Boolean(row);
}

export interface GeoUpdateOutcome {
  fetched: Array<{ kind: Kind; month: string }>;
  trouble: string | null;
}

export async function runGeoUpdate(db: Db = getDb(), now = new Date(), opts: { force?: boolean } = {}): Promise<GeoUpdateOutcome> {
  // A practice install fetches no file from DB-IP: the file it has stays, and nothing is said to be wrong.
  if (practiceGuardOn() && !env().GEO_SOURCE_URL) {
    console.warn(`analytics: ${PRACTICE_INSTALL_WORDS} The country file is not fetched.`);
    return { fetched: [], trouble: null };
  }
  const state = await getAnalyticsSettings(db);
  const month = monthOf(now);
  const kinds: Kind[] = ["country", ...((await regionsAsked(db)) ? (["city"] as const) : [])];
  const fetched: GeoUpdateOutcome["fetched"] = [];
  let trouble: string | null = null;
  for (const kind of kinds) {
    const have = kind === "country" ? state.geoFileMonth : state.geoCityMonth;
    if (!opts.force && have === month) continue;
    try {
      const got = await fetchKind(kind, now);
      fetched.push({ kind, month: got });
    } catch (err) {
      trouble = err instanceof GeoTrouble ? err.message : GEO_TROUBLE.noAnswer;
      console.error(`analytics: the ${kind} file was not taken: ${trouble}`);
      break;
    }
  }
  const country = fetched.find((f) => f.kind === "country")?.month;
  const city = fetched.find((f) => f.kind === "city")?.month;
  await db
    .update(analyticsSettings)
    .set({ geoCheckedAt: now, geoTrouble: trouble, ...(country ? { geoFileMonth: country } : {}), ...(city ? { geoCityMonth: city } : {}) })
    .where(eq(analyticsSettings.id, "default"));
  return { fetched, trouble };
}

/** The file for a month is up by the 3rd; otherwise a try a day. */
export function nextGeoRun(now: Date, done: boolean): Date {
  return done ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 3, 4)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 4));
}

export async function runGeoUpdateJob(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  const out = await runGeoUpdate(db, now).catch((err: unknown) => {
    console.error("analytics: the country file's update failed", err);
    return { fetched: [], trouble: GEO_TROUBLE.noAnswer };
  });
  await enqueueNextRun(db, "analytics.geo_update", jobId, nextGeoRun(now, out.trouble === null));
}

export async function enqueueGeoUpdateOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "analytics.geo_update", `analytics.geo_update:boot:${new Date().toISOString().slice(0, 13)}`);
}

/** Never held: it fetches a public file and sends nothing of the company's. */
export async function fetchCountryFileNow(db: Db, by: User, now = new Date()): Promise<Refused | { queued: true }> {
  if (!canManage(by)) return { error: ANALYTICS_REFUSE.manageFile };
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "analytics.country_file_asked", targetType: "settings" });
  await enqueueJob(db, "analytics.geo_update", { now: true }, { idempotencyKey: `analytics.geo_update:now:${now.toISOString().slice(0, 16)}` });
  return { queued: true };
}

export interface CountryFileState {
  /** `2026-12`, or null before one arrived. */
  month: string | null;
  cityMonth: string | null;
  checkedAt: Date | null;
  /** The last fetch's trouble in one line, or null. */
  trouble: string | null;
  stale: boolean;
}

export async function countryFileState(db: DbOrTx, now = new Date()): Promise<CountryFileState> {
  const s = await getAnalyticsSettings(db);
  return { month: s.geoFileMonth, cityMonth: s.geoCityMonth, checkedAt: s.geoCheckedAt, trouble: s.geoTrouble, stale: geoStale(s.geoFileMonth, now) };
}

export function geoStale(month: string | null, now = new Date()): boolean {
  if (!month) return false;
  const [y, m] = month.split("-").map(Number);
  return now.getTime() - Date.UTC(y!, m!, 1) > 45 * 86_400_000;
}
