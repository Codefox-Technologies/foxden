import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema/ops";

/**
 * 0081: the bounds of the outbound profile Cape sets up on Telnyx ("Cape transfers", `lib/provider/telnyx/plan.ts`
 * `desiredOutboundProfile`, which builds the profile from these): facts about Telnyx that the ledger and Settings → Calling
 * also need, kept here so neither reaches into the Telnyx setup code. Twilio has no
 * outbound profile: none of these apply to it.
 *  - `countries`: the only destinations the profile carries (Telnyx refuses any other);
 *  - `concurrentCalls`: its `concurrent_call_limit`, which Telnyx enforces: the ledger's profile scope cap on Telnyx;
 *  - `dailySpendLimitUsd`: its own daily spend limit. Telnyx stops new calls past it, whatever Cape's caps say;
 *  - `maxDestinationRate`: USD per minute. Telnyx refuses a dearer destination, which makes it a true bound for a
 *    destination Cape has no rate for (`lib/outbound/billing.ts` `ratesFor`).
 *
 * 0099: the bounds are the install's own, set in Settings → Calling (`setProfileBounds`) and kept on
 * `instance_settings.telnyx_profile` (one install, one Telnyx account, one profile). Null there is these defaults, the
 * bounds every install had before (US for the spike's test numbers, ZA for Cape's first market, AE and GB by the founder
 * 3 calls; USD 25 a day by D11; USD 0.50 a minute). A saved change reaches Telnyx when Settings →
 * Provider repairs the Outbound profile.
 */
export interface OutboundProfileBounds { countries: string[]; concurrentCalls: number; dailySpendLimitUsd: number; maxDestinationRate: number }
export const DEFAULT_TELNYX_OUTBOUND_PROFILE: OutboundProfileBounds = { countries: ["US", "ZA", "AE", "GB"], concurrentCalls: 3, dailySpendLimitUsd: 25,
  maxDestinationRate: 0.5 };
/** What an admin may set each bound to (Settings → Calling; `profileBoundsPost` in `lib/admin/calling.ts`). */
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

/** The install's bounds (the defaults while nobody has saved any). */
export async function readProfileBounds(q: DbOrTx): Promise<OutboundProfileBounds> {
  const [row] = await q.select({ stored: instanceSettings.telnyxProfile }).from(instanceSettings).where(eq(instanceSettings.id, "default"));
  return boundsFrom(row?.stored ?? null);
}
