import { createHash } from "node:crypto";
import { RING_PERIOD_S, ringTone } from "@/app/console/ring";
import { pcmWav } from "@/lib/recording/wav";
import { document, element } from "./twiml";

/**
 * What an agent hears while an outbound call she placed connects. A conference does not start until two participants
 * join, so until the answer she hears her leg's `waitUrl` (unset: Twilio's hold music). So the wait audio is the
 * South African ringback (`app/console/ring.ts`). It is a document looping one cycle, because whether Twilio loops a
 * bare audio `waitUrl` is not documented. Both routes are public: no input, no state, bounded work.
 */
const RINGBACK_PATH = "/api/voice/twilio/ringback";
const RINGBACK_AUDIO_PATH = "/api/voice/twilio/ringback-audio";
/** Both URLs carry the sound's fingerprint: Twilio caches `<Play>` media by URL, so a new sound needs a new URL. */
export const ringbackUrl = (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}${RINGBACK_PATH}?v=${ringbackVersion()}`;

/**
 * Near full scale: Twilio's wait audio path takes about 8 dB, and at 0.5 the ring reached the headset under the
 * callee's speech.
 */
const RINGBACK_PEAK = 0.95;
/** Plays of the cycle: ten minutes, far past the longest an outbound room waits (ring time is 15 to 40 s by the
 * `outbound_attempts_ring` check). The answer starts the room, which ends the wait audio at once. */
const RINGBACK_LOOPS = (10 * 60) / RING_PERIOD_S;

export function ringbackDocument(baseUrl: string): string {
  return document([element("Play", { loop: String(RINGBACK_LOOPS) }, [`${baseUrl.replace(/\/$/, "")}${RINGBACK_AUDIO_PATH}?v=${ringbackVersion()}`])]);
}

function ringbackVersion(): string {
  return createHash("sha256").update(ringbackWav()).digest("hex").slice(0, 12);
}

let cached: Buffer | null = null;
export function ringbackWav(): Buffer {
  if (cached) return cached;
  const tone = ringTone(8000);
  const peak = tone.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
  cached = pcmWav([tone.map(s => (s * RINGBACK_PEAK) / peak)], 8000);
  return cached;
}
