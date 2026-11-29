import { driverConfig } from "./config";
import type { DriverId } from "./types";

/**
 * Where a committed document tells the provider to call us back (DR §4.5: each
 * driver has its own paths, because each verifies its own way). Twilio's plans
 * have always named the legacy `/api/voice/*` aliases, and still do, so a
 * Twilio document is byte-identical to before; Telnyx's name
 * `/api/voice/telnyx/*`. The driver is the instance's unless a caller (a
 * golden test) names one.
 */
export type VoiceRoute = "dial-action" | "voicemail-done" | "recording-status" | "conference-status" | "call-status" | "menu";

export function voiceUrl(baseUrl: string, route: VoiceRoute, driver: DriverId = driverConfig().id): string {
  const base = baseUrl.replace(/\/$/, "");
  return driver === "twilio" ? `${base}/api/voice/${route}` : `${base}/api/voice/${driver}/${route}`;
}
