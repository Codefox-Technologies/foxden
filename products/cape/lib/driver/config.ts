import { z } from "zod/v3";
import { DRIVER_IDS, IMPLEMENTED_DRIVERS, type DriverId } from "./types";

/**
 * `CAPE_VOICE_DRIVER` (DR §4.4): one driver per instance, `twilio` unless set.
 * Both known drivers can run since Telnyx slice 2; a driver id this build does
 * not implement is still refused — by the env schema at startup, and here for
 * any reader that runs before it — rather than accepted and failing at the
 * first call. What a Telnyx instance can do yet (voicemail and the outage
 * fallback; no agent leg until slice 3) is `lib/driver/telnyx/index.ts`'s.
 */
export const voiceDriverSchema = z.enum(DRIVER_IDS).default("twilio").superRefine((id, ctx) => {
  if (!IMPLEMENTED_DRIVERS.includes(id)) ctx.addIssue({ code: "custom",
    message: `CAPE_VOICE_DRIVER=${id} is not implemented in this build; only ${IMPLEMENTED_DRIVERS.join(", ")} can run` });
});

/** The instance driver, from the environment alone (no credentials needed). */
export function driverConfig(raw: Record<string, string | undefined> = process.env): { id: DriverId } {
  return { id: voiceDriverSchema.parse(raw.CAPE_VOICE_DRIVER || undefined) };
}
