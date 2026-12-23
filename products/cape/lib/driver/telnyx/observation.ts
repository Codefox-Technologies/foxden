import { normalizeCallStatus } from "@/lib/driver/intake/call-status";
import { normalizeConference } from "@/lib/driver/intake/conference";
import { telnyxCallStatusReader, telnyxConferenceReader, type OurConnections } from "./fields";

/**
 * On an instance not running on Telnyx the engine has bound nothing under it, so every Telnyx observation is `unattributed` and its receipt
 * quarantined: evidence kept, no tenant's state touched.
 */
export function normalizeTelnyxCallStatus(inboxId: bigint, texmlAppId: OurConnections): Promise<void> {
  return normalizeCallStatus(telnyxCallStatusReader(texmlAppId), inboxId);
}

export function normalizeTelnyxConference(inboxId: bigint, texmlAppId: OurConnections): Promise<void> {
  return normalizeConference(telnyxConferenceReader(texmlAppId), inboxId);
}
