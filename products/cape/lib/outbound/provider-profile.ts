import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema/ops";

/**
 * Telnyx only: Twilio has no outbound profile. Telnyx itself refuses a country, a concurrent call, a day's spend or a
 * rate past these, whatever Cape's caps say. A saved change reaches Telnyx only when Settings → Provider repairs the
 * profile.
 */
export interface OutboundProfileBounds { countries: string[]; concurrentCalls: number; dailySpendLimitUsd: number; maxDestinationRate: number }
export const DEFAULT_TELNYX_OUTBOUND_PROFILE: OutboundProfileBounds = { countries: ["US", "ZA", "AE", "GB"], concurrentCalls: 3, dailySpendLimitUsd: 25,
  maxDestinationRate: 0.5 };
export const PROFILE_BOUND_RANGES = { countries: { min: 1, max: 50 }, concurrentCalls: { min: 1, max: 100 }, dailySpendLimitUsd: { min: 1, max: 10_000 },
  maxDestinationRate: { min: 0.01, max: 5 } } as const;

/** The stored value read as bounds: anything missing or out of range is the default's (never a wider guess). */
export function boundsFrom(stored: unknown): OutboundProfileBounds {
  const d = DEFAULT_TELNYX_OUTBOUND_PROFILE, s = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
  const within = (k: "concurrentCalls" | "dailySpendLimitUsd" | "maxDestinationRate") => {
    const v = s[k], r = PROFILE_BOUND_RANGES[k];
    return typeof v === "number" && Number.isFinite(v) && v >= r.min && v <= r.max ? v : d[k];
  };
  const countries = Array.isArray(s.countries) && s.countries.length && s.countries.every(c => typeof c === "string" && /^[A-Z]{2}$/.test(c))
    ? [...new Set(s.countries as string[])] : [...d.countries];
  return { countries, concurrentCalls: within("concurrentCalls"), dailySpendLimitUsd: within("dailySpendLimitUsd"), maxDestinationRate: within("maxDestinationRate") };
}

export async function readProfileBounds(q: DbOrTx): Promise<OutboundProfileBounds> {
  const [row] = await q.select({ stored: instanceSettings.telnyxProfile }).from(instanceSettings).where(eq(instanceSettings.id, "default"));
  return boundsFrom(row?.stored ?? null);
}
