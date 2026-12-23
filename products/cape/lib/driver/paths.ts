import { driverConfig } from "./config";
import type { DriverId } from "./types";

/**
 * Where a committed document tells the provider to call us back. Twilio's name the old `/api/voice/*` aliases; Telnyx's name
 * `/api/voice/telnyx/*`. The driver is the instance's unless a caller (a golden test) names one.
 */
export type VoiceRoute = "dial-action" | "voicemail-done" | "recording-status" | "conference-status" | "call-status" | "menu";

export function voiceUrl(baseUrl: string, route: VoiceRoute, driver: DriverId = driverConfig().id): string {
  const base = baseUrl.replace(/\/$/, "");
  return driver === "twilio" ? `${base}/api/voice/${route}` : `${base}/api/voice/${driver}/${route}`;
}
