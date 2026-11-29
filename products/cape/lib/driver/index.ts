import { twilioCredentials, type Env } from "@/lib/config/env";
import { providerTelnyx } from "@/lib/config/provider";
import { driverConfig } from "./config";
import { connectTelnyx, telnyxDriver } from "./telnyx";
import { connectTwilio, twilioDriver } from "./twilio";
import type { DocumentRenderer, DriverConnection, DriverId, VoiceDriver } from "./types";

/**
 * The driver factory (DR §4.4): one driver per instance, chosen by
 * `CAPE_VOICE_DRIVER` (default `twilio`). Everything outside `lib/driver/`
 * reaches a provider through here, never by importing a driver directly.
 */
export { driverConfig } from "./config";

const DRIVERS: Record<DriverId, { driver: VoiceDriver; configured(e: Env): boolean; connect(e: Env): DriverConnection | null }> = {
  twilio: { driver: twilioDriver, configured: e => twilioCredentials(e) !== null, connect: connectTwilio },
  telnyx: { driver: telnyxDriver, configured: e => { const t = providerTelnyx(e); return t.credentials !== null && t.accountSid !== null; }, connect: connectTelnyx },
};

function entry(id: DriverId) {
  const found = DRIVERS[id];
  if (!found) throw new Error(`voice_driver_unavailable:${id}`);
  return found;
}

/** The instance driver's credential-free half: render, verify, identity, statuses. */
export function getDriver(): VoiceDriver {
  return entry(driverConfig().id).driver;
}

/** The worker's credentialled half, or null when this instance has no credentials for its driver. */
export function connectDriver(e: Env): DriverConnection | null {
  return entry(e.CAPE_VOICE_DRIVER).connect(e);
}

/** The instance driver when its credential set is complete, else null (health: "can this instance place a call").
 * Telnyx's set is the one this process is bound to (`lib/config/provider.ts`). */
export function configuredDriver(e: Env): DriverId | null {
  return entry(e.CAPE_VOICE_DRIVER).configured(e) ? e.CAPE_VOICE_DRIVER : null;
}

/** The instance driver's document renderer; a driver without synchronous documents cannot answer a plan. */
export function renderer(): DocumentRenderer {
  const render = getDriver().render;
  if (!render) throw new Error("driver_has_no_documents");
  return render;
}
