import { createHash } from "node:crypto";
import { RING_PERIOD_S, ringTone } from "@/app/console/ring";
import { pcmWav } from "@/lib/recording/wav";
import { document, element } from "./twiml";

/**
 * What an agent hears while an outbound call she placed connects (Bastian, "the faintest of dial tones").
 *
 * Her browser leg starts the room and the customer is dialled into it, but "Conferences will not start until at least
 * two participants join" (twilio.com/docs/voice/twiml/conference, read), so until the answer she waits in a
 * room that has not started, hearing her leg's `waitUrl`: unset, Twilio's standard hold music. Voice Insights on his
 * call showed steady audio reaching her for all 27 s before the answer, while the console's own ring began only once the
 * carrier reported ringing, 19 s after the dial on a Cell C number. So the wait audio is the ringback: the South African
 * double ring the console draws (`app/console/ring.ts`, D1), from the moment she joins, through the call's own audio.
 *
 * The `waitUrl` is a document looping one 3 s cycle, because whether Twilio loops a bare audio `waitUrl` is not
 * documented ("Once the TwiML document located at the waitUrl runs out of verbs to execute, silence will be played").
 * Both routes are public like Telnyx's hold music (`lib/driver/telnyx/hold-audio.ts`): they take no input, read no
 * state, say nothing about any call and do bounded work (the 48 KB cycle is computed once per process).
 */
export const RINGBACK_PATH = "/api/voice/twilio/ringback";
export const RINGBACK_AUDIO_PATH = "/api/voice/twilio/ringback-audio";
/**
 * Both URLs carry the sound's fingerprint. Twilio caches `<Play>` media by URL, and the audio was served
 * `immutable` for a day: a change to the sound under the same URL could go on playing the old one. A new sound is a
 * new URL, fetched on the next call.
 */
export const ringbackUrl = (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}${RINGBACK_PATH}?v=${ringbackVersion()}`;

/**
 * Peak 0.95 (0.5). Bastian, again: "the dial tone is still almost non-existent". Measured on his
 * own call (Twilio Voice Insights, the browser leg's `audio_out`, 0–32767): the 0.5 file reached his headset at about
 * 6 800 (−14 dBFS; Twilio's wait audio path takes about 8 dB), a little under the callee's speech on the same call
 * (peaks 8 300). A network's ringback sits at or above speech, so the file now peaks near full scale: about +5.6 dB,
 * which puts the ring above the callee's voice instead of under it.
 */
export const RINGBACK_PEAK = 0.95;
/** Plays of the cycle: ten minutes, far past the longest an outbound room waits (ring time is 15 to 40 s by the
 * `outbound_attempts_ring` check). The answer starts the room, which ends the wait audio at once. */
export const RINGBACK_LOOPS = (10 * 60) / RING_PERIOD_S;

export function ringbackDocument(baseUrl: string): string {
  return document([element("Play", { loop: String(RINGBACK_LOOPS) }, [`${baseUrl.replace(/\/$/, "")}${RINGBACK_AUDIO_PATH}?v=${ringbackVersion()}`])]);
}

/** The sound's fingerprint: the first 12 hex digits of the WAV's SHA-256. */
export function ringbackVersion(): string {
  return createHash("sha256").update(ringbackWav()).digest("hex").slice(0, 12);
}

let cached: Buffer | null = null;
/** One cycle of the ring as an 8 kHz 16-bit mono WAV, the format `<Play>` already plays for the probe tone. */
export function ringbackWav(): Buffer {
  if (cached) return cached;
  const tone = ringTone(8000);
  const peak = tone.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
  cached = pcmWav([tone.map(s => (s * RINGBACK_PEAK) / peak)], 8000);
  return cached;
}
