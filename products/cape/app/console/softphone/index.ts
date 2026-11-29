import { createTelnyxSoftphone, defaults as telnyxDefaults } from "./telnyx";
import { createTwilioSoftphone } from "./twilio";
import type { DeviceCredential, SoftphoneAdapter } from "./types";

export * from "./types";

/**
 * One adapter per credential's driver (Telnyx since driver slice 3). `audioContext`
 * is the console run's one context, for the meters' taps; Twilio reports its own
 * volume and needs none.
 */
export function createSoftphone(credential: DeviceCredential, options: { audioContext?: () => AudioContext | null } = {}): SoftphoneAdapter {
  if (credential.driver === "twilio") return createTwilioSoftphone();
  if (credential.driver === "telnyx") return createTelnyxSoftphone({ ...telnyxDefaults(), audioContext: options.audioContext });
  throw new Error(`This console has no softphone for ${String(credential.driver)}.`);
}
