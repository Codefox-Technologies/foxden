import { document, element } from "@/lib/driver/xml";
import { HOLD_CAP_SECONDS } from "@/lib/engine/hold-spans";
import { TELNYX_API_ORIGIN } from "./api";

/**
 * Cape's own hold music for Telnyx (slice 4; DR §6 question 9). Twilio plays
 * its default hold music when a participant update names no `holdUrl`, and
 * Cape has always relied on that, so there is no Cape-hosted audio to reuse.
 * Telnyx supplies none, so the hold names this: a soft three-note chime (C5 E5
 * G5, each decaying over ~0.9 s) every four seconds, synthesised here — no
 * licence question, nothing to store — as an 8 kHz 16-bit mono WAV, the format
 * the probe tone already plays through `<Play>`.
 *
 * `HoldUrl` is the TeXML document (`/api/voice/telnyx/hold-music`), not the WAV,
 * so the loop is explicit; whether Telnyx would loop a bare audio `HoldUrl` is
 * not documented. Review E3 B3: the count is finite. Telnyx's `<Play>` page
 * (developers.telnyx.com/docs/voice/programmable-voice/texml-verbs/play, read)
 * says `loop` is "Times to repeat the audio" (default 1) and
 * gives `loop="0"` its "indefinitely" meaning only "When used with
 * `ringTone`"; for an audio URL `0` is undocumented and could mean zero plays.
 * So the file is repeated `HOLD_LOOPS` times: twice the hold cap (a caller is
 * never held longer than `HOLD_CAP_SECONDS` by an agent, and then rejoins a
 * queue bounded by its max wait), i.e. two hours of chime. Both routes are public, take no input and do bounded work: the
 * eight-second WAV is computed once per process (~128 KB).
 */
const RATE = 8000;
const SECONDS = 8;
const NOTES: Array<{ at: number; hz: number }> = [
  { at: 0, hz: 523.25 }, { at: 0.35, hz: 659.25 }, { at: 0.7, hz: 783.99 },
  { at: 4, hz: 523.25 }, { at: 4.35, hz: 659.25 }, { at: 4.7, hz: 783.99 },
];
const AMPLITUDE = 0.18 * 32767;
const ATTACK = 40; // 5 ms, so a note's onset does not click
const DECAY_PER_SECOND = 4;
/** Plays of the 8 s file: enough for twice the hold cap (900 at a 1-hour cap). */
export const HOLD_LOOPS = Math.ceil(2 * HOLD_CAP_SECONDS / SECONDS);

export const HOLD_MUSIC_PATH = "/api/voice/telnyx/hold-music";
export const HOLD_AUDIO_PATH = "/api/voice/telnyx/hold-audio";
export const holdMusicUrl = (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}${HOLD_MUSIC_PATH}`;

/** The `HoldUrl` document: our WAV, looped until the hold is lifted. */
export function holdMusicDocument(baseUrl: string): string {
  return document([element("Play", { loop: String(HOLD_LOOPS) }, [`${baseUrl.replace(/\/$/, "")}${HOLD_AUDIO_PATH}`])]);
}

/**
 * The same hold music hosted by Telnyx (founder: a hold must not
 * depend on Cape's server, or the tunnel in front of it, at the moment of
 * hold — the 19:40 spike run held in silence while the Funnel dropped
 * Telnyx's requests). Two Media Storage files (the outage fallback is TeXML
 * Bins, not these); `scripts/telnyx-setup.ts --apply` uploads them:
 *  - `cape-hold.wav`: `holdAudioWav()`, byte for byte;
 *  - `cape-hold.xml`: the `HoldUrl` document, `<Play mediaStorage="true">`
 *    naming the WAV — "When `mediaStorage="true"` is used the verb expects a
 *    `media_name` instead of a URL" (developers.telnyx.com/docs/voice/
 *    programmable-voice/texml-verbs/play, read) — looped as the
 *    Cape-hosted document is.
 *
 * NOT a `HoldUrl` (four real holds): `/v2/media/<name>` is the
 * Media Storage API's own metadata, behind the account's bearer — 401 to a
 * plain GET, JSON with one — and `…/download` is no better. Telnyx's TeXML
 * fetcher sends no credentials, so a hold naming it was confirmed held while
 * Telnyx spoke its ~3.5 s application-error prompt and then played nothing
 * (Telnyx call events: `conference_participant_speak_started`, never
 * `…_playback_started`; the profile-B recording: speech at 150–180 Hz, then
 * digital silence). Every hold names Cape's own
 * `/api/voice/telnyx/hold-music` until a Telnyx-hosted document Telnyx can
 * fetch unauthenticated (a TeXML Bin, say) is proven on a real call;
 * `CAPE_TELNYX_HOLD_MEDIA` is refused at boot meanwhile (`lib/config/env.ts`).
 */
export const HOLD_MEDIA_AUDIO = "cape-hold.wav";
export const HOLD_MEDIA_DOCUMENT = "cape-hold.xml";
export const telnyxMediaUrl = (mediaName: string) => `${TELNYX_API_ORIGIN}/v2/media/${encodeURIComponent(mediaName)}`;

export function holdMediaDocument(): string {
  return document([element("Play", { loop: String(HOLD_LOOPS), mediaStorage: "true" }, [HOLD_MEDIA_AUDIO])]);
}

let cached: Uint8Array | null = null;
export function holdAudioWav(): Uint8Array {
  if (cached) return cached;
  const samples = new Float64Array(RATE * SECONDS);
  for (const note of NOTES) {
    const start = Math.round(note.at * RATE);
    for (let i = 0; start + i < samples.length && i < RATE * 1.2; i++) {
      const envelope = Math.min(1, i / ATTACK) * Math.exp((-DECAY_PER_SECOND * i) / RATE);
      samples[start + i] += envelope * Math.sin((2 * Math.PI * note.hz * i) / RATE);
    }
  }
  const dataBytes = samples.length * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i); };
  ascii(0, "RIFF"); view.setUint32(4, 36 + dataBytes, true); ascii(8, "WAVE");
  ascii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, "data"); view.setUint32(40, dataBytes, true);
  // Overlapping notes sum; clamp so the mix can never wrap.
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(AMPLITUDE * samples[i]))), true);
  cached = out;
  return out;
}
