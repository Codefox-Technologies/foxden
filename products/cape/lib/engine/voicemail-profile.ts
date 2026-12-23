import { driverConfig } from "@/lib/driver/config";

export const PROFILE_V = "twilio-v-voicemail";
export const TELNYX_PROFILE_V = "telnyx-v-voicemail";
export const VOICEMAIL_PROFILES: readonly string[] = [PROFILE_V, TELNYX_PROFILE_V];
export const isVoicemailProfile = (profileId: string | null | undefined) => !!profileId && VOICEMAIL_PROFILES.includes(profileId);
export function voicemailProfile(): string {
  return driverConfig().id === "telnyx" ? TELNYX_PROFILE_V : PROFILE_V;
}
