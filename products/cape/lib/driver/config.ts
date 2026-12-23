import { z } from "zod/v3";
import { DRIVER_IDS, IMPLEMENTED_DRIVERS, type DriverId } from "./types";

/** An explicit server choice always wins. Without a pin or saved choice Cape starts on Twilio. */
export const voiceDriverSchema = z.enum(DRIVER_IDS).default("twilio").superRefine((id, ctx) => {
  if (!IMPLEMENTED_DRIVERS.includes(id)) ctx.addIssue({ code: "custom",
    message: `CAPE_VOICE_DRIVER=${id} is not implemented in this build; only ${IMPLEMENTED_DRIVERS.join(", ")} can run` });
});

// Next bundles instrumentation and routes separately. Share one snapshot in
// this process. The worker takes its own snapshot once, before binding.
const state = globalThis as typeof globalThis & { __capeVoiceDriver?: DriverId };
export function setSavedDriver(id: DriverId | null) { state.__capeVoiceDriver = id ?? undefined; }
export function driverPinned() { return !!process.env.CAPE_VOICE_DRIVER?.trim(); }

export function driverConfig(raw?: Record<string, string | undefined>): { id: DriverId } {
  const pin = (raw ?? process.env).CAPE_VOICE_DRIVER?.trim();
  return { id: voiceDriverSchema.parse(pin || (raw ? undefined : state.__capeVoiceDriver)) };
}
