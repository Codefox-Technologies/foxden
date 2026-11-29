import { normalizeCallStatus } from "@/lib/driver/intake/call-status";
import { normalizeConference } from "@/lib/driver/intake/conference";
import { telnyxCallStatusReader, telnyxConferenceReader, type OurConnections } from "./fields";

/**
 * TeXML status callbacks → observations, through the same neutral intake as
 * Twilio's. With the instance on Twilio (always, until slice 2) the engine has
 * bound nothing under `telnyx`, so every Telnyx observation is `unattributed`
 * and its receipt quarantined: evidence kept, no tenant's state touched.
 *
 * Not in slice 1: a sweep for Telnyx receipts stranded between intake and
 * normalization (Twilio's runs in the worker's connected driver, which is
 * only ever the instance driver). A stranded one stays pending, untouched.
 */
export function normalizeTelnyxCallStatus(inboxId: bigint, texmlAppId: OurConnections): Promise<void> {
  return normalizeCallStatus(telnyxCallStatusReader(texmlAppId), inboxId);
}

export function normalizeTelnyxConference(inboxId: bigint, texmlAppId: OurConnections): Promise<void> {
  return normalizeConference(telnyxConferenceReader(texmlAppId), inboxId);
}
