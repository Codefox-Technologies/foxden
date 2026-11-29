/**
 * WAV inspection for the recording import (`05` v3 RC-5) and the E4
 * attribution analysis (XP-9, gate G4).
 *
 * Twilio serves 8 kHz, 16-bit linear PCM WAV; a wideband Telnyx caller's
 * voicemail is 16 kHz (`ACCEPTED_SAMPLE_RATES`). The import asserts the header
 * against what the PROFILE declares — a channel-count mismatch is an import
 * fault, never a retry with a different guess — and the energy check is
 * asymmetric: identical channels on a two-channel profile are a duplicated
 * mono download (a fault), while a silent channel is only suspect.
 */
/**
 * The founder's ruling: a recording at 8 kHz (G.711) or 16 kHz
 * (HD / G.722 — a SIP or WebRTC wideband caller; Telnyx on-net negotiates it)
 * is imported as it is, WAV or MP3. Nothing is resampled: every analysis below
 * reads the rate from the header. Any other rate is still an import fault.
 */
export const ACCEPTED_SAMPLE_RATES: readonly number[] = [8000, 16000];
export const sampleRateFault = (sampleRate: number): string | null => ACCEPTED_SAMPLE_RATES.includes(sampleRate) ? null : `sample_rate_${sampleRate}`;

/**
 * Review E1 B2, for a driver whose duration is an upper bound (Telnyx: `<Record
 * trim="trim-silence">` reports the untrimmed length). Real voicemails
 * came in 1.4 s (7 → 5.58) and 4.5 s (11 → 6.5) short. Under 0.5 s of audio is
 * no message at all.
 *
 * Reliability B narrowed E1 B2's other floor, "a shortfall beyond 2 × 5 s
 * + 1 s is truncation", to recordings that are not trimmed. Its premise (the
 * voicemail's `<Record timeout="5">` ends a silent recording, so each end loses at
 * most ~5 s) fails at the start: Telnyx's timeout never ends a recording on the
 * caller's leading silence, and trimming then takes all of it. 105 harness
 * voicemails, each the same intact 8 s tone after 5–13 s of silence, came in
 * 2.4–13.9 s short (one refused as truncated). A recording whose profile starts at
 * the first audio (`start_boundary = 'first-audio'`: voicemail) is therefore
 * bounded below only by MIN_AUDIO_MS; a file cut short in transit is refused by
 * its own header instead (`wav_truncated` / `mp3_truncated`), which is the
 * truncation the floor stood in for. Untrimmed recordings keep the 11 s floor.
 */
const MIN_AUDIO_MS = 500;
const MAX_TRIM_MS = 11_000;

/**
 * The import's length check (`./import.ts`): the file against the provider's own duration (`declaredMs`, null when the
 * provider gave none). A driver whose duration is exact (Twilio) is held to ±1 s; one whose duration is an upper bound
 * (`exact` false: Telnyx) to 1 s over, and to the floors above.
 */
export function durationFault(file: { durationMs: number; frames: number }, declaredMs: number | null, exact: boolean,
  startBoundary: string | null): string | null {
  const off = file.durationMs - (declaredMs ?? 0);
  if (declaredMs !== null && (exact ? Math.abs(off) > 1000 : off > 1000)) return `duration_${file.durationMs}_vs_${declaredMs}`;
  if (exact) return null;
  // Review E1 B2: an upper bound still needs a floor, or a lost message reads as a delivered one.
  if (file.frames === 0) return "wav_empty";
  if (file.durationMs < MIN_AUDIO_MS || (startBoundary !== "first-audio" && declaredMs !== null && -off > MAX_TRIM_MS))
    return `duration_short_${file.durationMs}_vs_${declaredMs ?? "unknown"}`;
  return null;
}

export interface WavInfo { channels: number; sampleRate: number; bitsPerSample: number; dataOffset: number; dataBytes: number; frames: number; durationMs: number }

export function parseWav(buf: Buffer): WavInfo {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error("wav_not_riff");
  let offset = 12, fmt: { channels: number; sampleRate: number; bitsPerSample: number; format: number } | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4), size = buf.readUInt32LE(offset + 4), body = offset + 8;
    if (id === "fmt ") {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bitsPerSample: buf.readUInt16LE(body + 14) };
    } else if (id === "data") {
      if (!fmt) throw new Error("wav_data_before_fmt");
      if (fmt.format !== 1) throw new Error("wav_not_pcm");
      // Reliability B: a file cut short in transit declares more than arrived (every real file's size is exact:
      // all 420 recordings on the spike). 0xFFFFFFFF is a streamed WAV's "unknown", read to the end as before.
      if (size !== 0xffffffff && size > buf.length - body) throw new Error(`wav_truncated_${buf.length - body}_of_${size}`);
      const dataBytes = Math.min(size, buf.length - body);
      const frames = Math.floor(dataBytes / (fmt.channels * (fmt.bitsPerSample / 8)));
      return { channels: fmt.channels, sampleRate: fmt.sampleRate, bitsPerSample: fmt.bitsPerSample, dataOffset: body, dataBytes, frames,
        durationMs: Math.round((frames / fmt.sampleRate) * 1000) };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("wav_no_data");
}

/** 16-bit samples of one channel, as floats in [-1, 1). */
export function channelSamples(buf: Buffer, info: WavInfo, channel: number): Float32Array {
  if (info.bitsPerSample !== 16) throw new Error("wav_not_16_bit");
  const out = new Float32Array(info.frames);
  const stride = info.channels * 2;
  for (let i = 0; i < info.frames; i++) out[i] = buf.readInt16LE(info.dataOffset + i * stride + channel * 2) / 32768;
  return out;
}

export function rms(samples: Float32Array, from = 0, to = samples.length): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

/** Goertzel power of one frequency over a window — the band-energy probe E4 classifies channels with. */
export function tonePower(samples: Float32Array, sampleRate: number, hz: number, from: number, to: number): number {
  const k = Math.round(((to - from) * hz) / sampleRate), w = (2 * Math.PI * k) / (to - from), coeff = 2 * Math.cos(w);
  let s1 = 0, s2 = 0;
  for (let i = from; i < to; i++) { const s0 = samples[i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
  return (s1 * s1 + s2 * s2 - coeff * s1 * s2) / ((to - from) * (to - from));
}

export interface EnergyReport { channels: number; rms: number[]; identical: boolean }
export function energyReport(buf: Buffer, info: WavInfo): EnergyReport {
  const chans = Array.from({ length: info.channels }, (_, c) => channelSamples(buf, info, c));
  let identical = info.channels > 1;
  if (identical) for (let i = 0; i < info.frames && identical; i++) if (chans[0][i] !== chans[1][i]) identical = false;
  return { channels: info.channels, rms: chans.map(c => rms(c)), identical };
}

/**
 * E4's classifier: in 100 ms windows, which channel carries the caller's 1 kHz
 * probe and which the agent's 2 kHz probe. The caller must be on channel 1 in
 * every window where the caller's probe is present (RP-4: 100%, never averaged).
 */
export interface AttributionVerdict {
  windows: number; callerWindows: number; agentWindows: number;
  callerOnChannel1: number; callerOnChannel2: number; agentOnChannel1: number; agentOnChannel2: number;
  verdict: "customer-on-channel-1" | "customer-on-channel-2" | "mixed" | "no-probe";
}
/** Seconds from capture start, [from, to), during which both parties were present and unheld (RC-5). */
export type Span = [number, number];
export function classifyProbes(buf: Buffer, info: WavInfo, opts = { callerHz: 1000, agentHz: 2000, windowMs: 100, dominance: 10, floor: 1e-5, share: 0.05 },
  spans?: Span[]): AttributionVerdict {
  if (info.channels !== 2) throw new Error("attribution_needs_two_channels");
  const [c1, c2] = [channelSamples(buf, info, 0), channelSamples(buf, info, 1)];
  const size = Math.round((info.sampleRate * opts.windowMs) / 1000);
  const v = { windows: 0, callerWindows: 0, agentWindows: 0, callerOnChannel1: 0, callerOnChannel2: 0, agentOnChannel1: 0, agentOnChannel2: 0 };
  for (let from = 0; from + size <= info.frames; from += size) {
    // Outside the both-present spans, channel 2 is hold music or silence —
    // classifying there measures the treatment, not the attribution.
    const t = from / info.sampleRate;
    if (spans && !spans.some(([a, b]) => t >= a && t + opts.windowMs / 1000 <= b)) continue;
    v.windows++;
    for (const [hz, key] of [[opts.callerHz, "caller"], [opts.agentHz, "agent"]] as const) {
      const p1 = tonePower(c1, info.sampleRate, hz, from, from + size), p2 = tonePower(c2, info.sampleRate, hz, from, from + size);
      if (Math.max(p1, p2) < opts.floor) continue;
      // A probe is ON a channel only where it is a real share of that
      // channel's own energy. Found on the first live batch: the agent's
      // 2 kHz tone leaks ~500× weaker energy into the 1 kHz bin (codec and
      // gating artefacts); against the other channel's silence, a pure
      // cross-channel ratio counted that whisper as the caller on channel 2.
      const on1 = p1 >= opts.share * rms(c1, from, from + size) ** 2, on2 = p2 >= opts.share * rms(c2, from, from + size) ** 2;
      // …and only where one channel clearly dominates: acoustic leakage
      // between two devices in one room reaches the other channel too.
      if (on1 && p1 >= p2 * opts.dominance) { v[`${key}Windows`]++; v[`${key}OnChannel1`]++; }
      else if (on2 && p2 >= p1 * opts.dominance) { v[`${key}Windows`]++; v[`${key}OnChannel2`]++; }
    }
  }
  const verdict = v.callerWindows === 0 ? "no-probe"
    : v.callerOnChannel2 === 0 && v.agentOnChannel1 === 0 ? "customer-on-channel-1"
    : v.callerOnChannel1 === 0 && v.agentOnChannel2 === 0 ? "customer-on-channel-2" : "mixed";
  return { ...v, verdict };
}

/**
 * Who spoke when, for a hand-made test call with no probe tones (Telnyx slice 5
 * proof): in 100 ms windows, a channel "talks" where its level is above the
 * floor (−40 dBFS) and 10 dB over the other channel's. Runs of one channel's
 * windows, bridged across short silences, become spans; spans under half a
 * second are dropped and at most `maxSpans` are kept. A tester who speaks only
 * as the caller (agent muted), then only as the agent (caller muted), expects
 * a channel-1 span, then a channel-2 span. Evidence for a human, never a gate
 * the import applies.
 */
export interface TalkReport {
  windows: number; channel1Windows: number; channel2Windows: number; bothWindows: number;
  spans: Array<{ channel: 1 | 2; fromMs: number; toMs: number }>;
}
export function classifyTalk(buf: Buffer, info: WavInfo, opts = { windowMs: 100, floor: 0.01, dominance: Math.sqrt(10), bridgeMs: 500, minSpanMs: 500, maxSpans: 40 }): TalkReport {
  if (info.channels !== 2) throw new Error("talk_needs_two_channels");
  const [c1, c2] = [channelSamples(buf, info, 0), channelSamples(buf, info, 1)];
  const size = Math.round((info.sampleRate * opts.windowMs) / 1000);
  const r = { windows: 0, channel1Windows: 0, channel2Windows: 0, bothWindows: 0 };
  const runs: TalkReport["spans"] = [];
  for (let from = 0, w = 0; from + size <= info.frames; from += size, w++) {
    r.windows++;
    const a = rms(c1, from, from + size), b = rms(c2, from, from + size);
    const channel = a >= opts.floor && a >= b * opts.dominance ? 1 : b >= opts.floor && b >= a * opts.dominance ? 2 : null;
    if (!channel) { if (a >= opts.floor || b >= opts.floor) r.bothWindows++; continue; }
    r[channel === 1 ? "channel1Windows" : "channel2Windows"]++;
    const fromMs = w * opts.windowMs, last = runs[runs.length - 1];
    if (last && last.channel === channel && fromMs - last.toMs <= opts.bridgeMs) last.toMs = fromMs + opts.windowMs;
    else runs.push({ channel, fromMs, toMs: fromMs + opts.windowMs });
  }
  return { ...r, spans: runs.filter(s => s.toMs - s.fromMs >= opts.minSpanMs).slice(0, opts.maxSpans) };
}

/** A test WAV: 16-bit, 8 kHz unless given, one generator per channel. */
export function synthWav(seconds: number, channels: Array<(t: number) => number>, sampleRate = 8000): Buffer {
  const frames = Math.round(seconds * sampleRate), dataBytes = frames * channels.length * 2, buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + dataBytes, 4); buf.write("WAVE", 8); buf.write("fmt ", 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(channels.length, 22); buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels.length * 2, 28); buf.writeUInt16LE(channels.length * 2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) channels.forEach((gen, c) =>
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(gen(i / sampleRate) * 32767))), 44 + (i * channels.length + c) * 2));
  return buf;
}

/** Decoded float channels (an MP3, `./mp3.ts`) as an in-memory 16-bit PCM WAV, so every check above runs on them unchanged. */
export function pcmWav(channels: Float32Array[], sampleRate: number): Buffer {
  const frames = channels[0]?.length ?? 0, buf = synthWav(0, channels.map(() => () => 0), sampleRate), dataBytes = frames * channels.length * 2;
  const out = Buffer.alloc(44 + dataBytes);
  buf.copy(out, 0, 0, 44); out.writeUInt32LE(36 + dataBytes, 4); out.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) channels.forEach((c, ch) =>
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(c[i] * 32767))), 44 + (i * channels.length + ch) * 2));
  return out;
}
