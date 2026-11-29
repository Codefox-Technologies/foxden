import { driverConfig } from "@/lib/driver/config";

/** Profile V (`05` v3 §5.1) per driver: the one voicemail recording shape, named once for the engine, the import and the executor's fence. */
export const PROFILE_V = "twilio-v-voicemail";
/** Telnyx slice 2 (DR G4): TeXML `<Record channels="single" format="wav">`. Declared with no evidenceRef —
 * the first real Telnyx voicemail whose import verifies one 8 kHz channel is the evidence (DX report). */
export const TELNYX_PROFILE_V = "telnyx-v-voicemail";
/** Every driver's profile V: a voicemail segment is one of these, whichever driver recorded it. */
export const VOICEMAIL_PROFILES: readonly string[] = [PROFILE_V, TELNYX_PROFILE_V];
export const isVoicemailProfile = (profileId: string | null | undefined) => !!profileId && VOICEMAIL_PROFILES.includes(profileId);
/** The instance driver's profile V: what a new voicemail is recorded under. */
export function voicemailProfile(): string {
  return driverConfig().id === "telnyx" ? TELNYX_PROFILE_V : PROFILE_V;
}
