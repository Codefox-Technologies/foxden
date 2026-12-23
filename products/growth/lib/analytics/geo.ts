import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import { Reader, type CityResponse, type CountryResponse } from "mmdb-lib";
import { env } from "@/lib/config/env";

/**
 * The address is looked up in memory and dropped. With no file, every lookup answers no place (`''`), and counting
 * goes on.
 */

export interface GeoPlace {
  /** Two capital letters, or `''` for unknown. */
  country: string;
  /** The region's ISO code where the file has one, else its English name; `''` unless regions are read. */
  region: string;
}
export const NO_PLACE: GeoPlace = { country: "", region: "" };

export interface GeoLookup {
  find(address: string, regions: boolean): GeoPlace;
}

export const geoDir = (): string => env().GEO_DIR ?? path.join(env().STORAGE_DIR, "geo");
export const GEO_FILES = { country: "country.mmdb", city: "city.mmdb" } as const;

/** An IPv4-mapped IPv6 address as its IPv4, brackets and zones gone. */
export const bareAddress = (address: string): string => address.trim().replace(/^\[|\]$/g, "").replace(/%.*$/, "").replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");

const COUNTRY = /^[A-Z]{2}$/;

export function mmdbLookup(country: Buffer, city?: Buffer | null): GeoLookup {
  const c = new Reader<CountryResponse>(country);
  const r = city ? new Reader<CityResponse>(city) : null;
  return {
    find(address, regions) {
      try {
        const ip = bareAddress(address);
        if (regions && r) {
          const hit = r.get(ip);
          const iso = hit?.country?.iso_code ?? "";
          const sub = hit?.subdivisions?.[0];
          return { country: COUNTRY.test(iso) ? iso : "", region: COUNTRY.test(iso) ? (sub?.iso_code ?? sub?.names?.en ?? "").slice(0, 80) : "" };
        }
        const iso = c.get(ip)?.country?.iso_code ?? "";
        return { country: COUNTRY.test(iso) ? iso : "", region: "" };
      } catch {
        return NO_PLACE;
      }
    },
  };
}

export function tableLookup(rows: ReadonlyArray<{ from: string; to: string; country: string; region?: string }>): GeoLookup & { calls: number } {
  const n = (ip: string) => ip.split(".").reduce((a, p) => a * 256 + Number(p), 0);
  const ranges = rows.map((r) => ({ from: n(r.from), to: n(r.to), country: r.country, region: r.region ?? "" }));
  const table = {
    calls: 0,
    find(address: string, regions: boolean): GeoPlace {
      table.calls += 1;
      const ip = bareAddress(address);
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return NO_PLACE;
      const v = n(ip);
      const hit = ranges.find((r) => v >= r.from && v <= r.to);
      return hit ? { country: hit.country, region: regions ? hit.region : "" } : NO_PLACE;
    },
  };
  return table;
}

interface GeoHeld {
  lookup: GeoLookup | null;
  read: { country: number; city: number };
  checkedAt: number;
  checking: Promise<void> | null;
  /** A test's lookup, used as it is. */
  forTests: GeoLookup | null;
}
const HELD: GeoHeld = ((globalThis as { __growthGeo?: GeoHeld }).__growthGeo ??= { lookup: null, read: { country: 0, city: 0 }, checkedAt: 0, checking: null, forTests: null });

const mtime = (file: string) => stat(file).then((s) => s.mtimeMs, () => 0);

export async function refreshGeo(): Promise<void> {
  const dir = geoDir();
  const [country, city] = await Promise.all([mtime(path.join(dir, GEO_FILES.country)), mtime(path.join(dir, GEO_FILES.city))]);
  HELD.checkedAt = Date.now();
  if (country === HELD.read.country && city === HELD.read.city) return;
  try {
    const [c, r] = await Promise.all([country ? readFile(path.join(dir, GEO_FILES.country)) : null, city ? readFile(path.join(dir, GEO_FILES.city)) : null]);
    HELD.lookup = c ? mmdbLookup(c, r) : null;
  } catch (err) {
    console.error("analytics: the country file could not be read; countries wait for the next", err instanceof Error ? err.message : err);
    HELD.lookup = null;
  }
  HELD.read = { country, city };
}

/**
 * Never waits: a lookup not read yet is read behind the caller, and this answer is no place. The address is used here
 * and nowhere else.
 */
export function lookupPlace(address: string | null, opts: { regions: boolean }): GeoPlace {
  if (HELD.forTests) return address ? HELD.forTests.find(address, opts.regions) : NO_PLACE;
  if (!HELD.checking && Date.now() - HELD.checkedAt > 60_000) {
    HELD.checking = refreshGeo()
      .catch(() => {})
      .finally(() => {
        HELD.checking = null;
      });
  }
  return address && HELD.lookup ? HELD.lookup.find(address, opts.regions) : NO_PLACE;
}

export async function placeOf(address: string | null, opts: { regions: boolean }): Promise<GeoPlace> {
  if (!HELD.forTests && !HELD.checkedAt) await refreshGeo().catch(() => {});
  return lookupPlace(address, opts);
}

/** Null puts back the file's. */
export function setGeoLookupForTests(lookup: GeoLookup | null): void {
  HELD.forTests = lookup;
  HELD.lookup = null;
  HELD.read = { country: 0, city: 0 };
  HELD.checkedAt = 0;
}

export function countryName(iso: string): string {
  if (!COUNTRY.test(iso)) return "Unknown";
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(iso) ?? iso;
  } catch {
    return iso;
  }
}

/** DB-IP's licence asks for this line wherever a country shows (CC BY 4.0). */
export const GEO_CREDIT = { words: "IP Geolocation by DB-IP", href: "https://db-ip.com" } as const;
