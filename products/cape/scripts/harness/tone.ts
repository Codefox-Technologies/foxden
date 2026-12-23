/**
 * 8 kHz 16-bit mono WAV: the one format both Twilio's <Play> and Chromium's fake audio capture read without
 * transcoding. Both frequencies fit a whole number of cycles into a half second, so the loop seam is click-free.
 */
export const PROBE_HZ = [1000, 2000] as const;
export type ProbeHz = (typeof PROBE_HZ)[number];
export const MAX_PROBE_SECONDS = 120;
const SAMPLE_RATE = 8000;

const HALF = SAMPLE_RATE / 2;
const RAMP = 40; // 5 ms fade in/out on each beep, so the edges do not click
const AMPLITUDE = 0.5 * 32767;

export function probeToneWav(hz: ProbeHz, seconds: number): Uint8Array {
  if (!PROBE_HZ.includes(hz)) throw new RangeError(`hz must be one of ${PROBE_HZ.join(", ")}`);
  return beepWav(hz, seconds);
}

/**
 * No sum or difference of two agents' tones lands on a third, and each fits a whole number of cycles into the
 * half-second beep.
 */
export const AGENT_TONE_HZ = { a: 2000, b: 1300, lead: 2900 } as const;
export type AgentToneHz = (typeof AGENT_TONE_HZ)[keyof typeof AGENT_TONE_HZ];
export function agentToneWav(hz: AgentToneHz, seconds: number): Uint8Array {
  if (!Object.values(AGENT_TONE_HZ).includes(hz)) throw new RangeError(`hz must be one of ${Object.values(AGENT_TONE_HZ).join(", ")}`);
  return beepWav(hz, seconds);
}

function beepWav(hz: number, seconds: number): Uint8Array {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_PROBE_SECONDS)
    throw new RangeError(`seconds must be an integer in 1..${MAX_PROBE_SECONDS}`);

  const period = new Int16Array(SAMPLE_RATE); // second half stays silent
  for (let i = 0; i < HALF; i++) {
    const envelope = Math.min(1, i / RAMP, (HALF - 1 - i) / RAMP);
    period[i] = Math.round(AMPLITUDE * envelope * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE));
  }

  const dataBytes = SAMPLE_RATE * seconds * 2;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const ascii = (offset: number, s: string) => { for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i); };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);

  const periodBytes = new Uint8Array(period.buffer); // little-endian on every platform we run
  for (let s = 0; s < seconds; s++) out.set(periodBytes, 44 + s * periodBytes.length);
  return out;
}
