/**
 * What the agent's own browser does to a call's sound, from the call's WebRTC stats, filed as one report at its end. Levels are
 * WebRTC's audio energy (true RMS, dBFS): Twilio's own `audio_in`/`audio_out` samples are a log-scale spectral average, not
 * volume. Best-effort: a field the browser does not give is left out, and nothing here may throw into the call or hold it up.
 */

import { dbfsFromSamples } from "../levels";
import { createSpectrum } from "./spectrum";

type Stat = { id: string; type: string; [key: string]: unknown };
export type StatsLike = { forEach(each: (stat: Stat) => void): void; get(id: string): Stat | undefined };
type Mic = { label?: string; echoCancellation?: boolean; autoGainControl?: boolean; noiseSuppression?: boolean; sampleRate?: number;
  channelCount?: number; latencyMs?: number;
  bluetooth?: boolean; chosen?: boolean };
type Voice = { brightPct?: number; rolloffHz?: number; voicedPct?: number; voiceLevelDbfs?: number; bitrateKbps?: number };
export type DeviceEvent = { atSec: number; what: "devices-changed" | "mic-ended" | "mic-muted" | "mic-unmuted" | "mic-switched"; label?: string };
/** At most this many device events in one report: a flapping headset fills a report with nothing new. */
export const MAX_EVENTS = 12;

export const BLUETOOTH = /bluetooth|hands-?free/i;

export type AudioReport = {
  samples: number;
  devices?: { mic?: Mic; output?: { label: string; bluetooth?: boolean }; audioContext?: { baseLatencyMs?: number; outputLatencyMs?: number };
    sameDevice?: boolean };
  received?: Voice & {
    codec?: string; packetsReceived?: number; packetsLost?: number; jitterMs?: number; jitterMaxMs?: number;
    jitterBufferMs?: number; jitterBufferTargetMs?: number;
    concealedPct?: number; insertedForDeceleration?: number; removedForAcceleration?: number;
    levelDbfs?: number;
  };
  playout?: { delayMs?: number; synthesizedMs?: number };
  sent?: Voice & { levelDbfs?: number; codec?: string };
  network?: {
    rttMs?: number; rttMaxMs?: number; candidateType?: string; protocol?: string; relayProtocol?: string;
    remoteRttMs?: number; remoteRttMaxMs?: number; fractionLost?: number;
  };
  browser?: { userAgent?: string; connection?: { effectiveType?: string; type?: string } };
  events?: DeviceEvent[];
};

const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
const text = (v: unknown) => typeof v === "string" && v ? v : undefined;
const num = (stat: Stat | undefined, key: string) => number(stat?.[key]);
const ms = (seconds: number | undefined) => seconds === undefined ? undefined : round(seconds * 1000);
const ratio = (a: number | undefined, b: number | undefined) => a !== undefined && b ? a / b : undefined;
const max = (a: number | undefined, b: number | undefined) => a === undefined ? b : b === undefined ? a : Math.max(a, b);
/** Mean square of the audio level (0..1, full scale) as dBFS, floored at -127 (RFC 6464's silence). */
const dbfs = (energy: number | undefined, seconds: number | undefined) =>
  energy !== undefined && seconds ? Math.max(-127, round(10 * Math.log10(energy / seconds))) : undefined;
function defined<T extends object>(group: T): T | undefined {
  const kept = Object.entries(group).filter(([, v]) => v !== undefined);
  return kept.length ? Object.fromEntries(kept) as T : undefined;
}

export function summarise(prev: AudioReport | null, stats: StatsLike): AudioReport {
  const all: Stat[] = [];
  stats.forEach(stat => all.push(stat));
  const find = (type: string) => all.find(s => s.type === type && (s.kind === undefined || s.kind === "audio"));
  const byId = (id: unknown) => typeof id === "string" ? stats.get(id) : undefined;
  const inbound = find("inbound-rtp"), source = find("media-source"), remote = find("remote-inbound-rtp"), outbound = find("outbound-rtp");
  const playout = byId(inbound?.playoutId) ?? find("media-playout");
  // The pair the transport says it uses (Chrome); Firefox names none, so the nominated pair that works.
  const pair = byId(find("transport")?.selectedCandidatePairId)
    ?? all.find(s => s.type === "candidate-pair" && s.nominated === true && s.state === "succeeded");
  const local = byId(pair?.localCandidateId);
  const emitted = num(inbound, "jitterBufferEmittedCount");
  const jitterMs = ms(num(inbound, "jitter")), rttMs = ms(num(pair, "currentRoundTripTime")), remoteRttMs = ms(num(remote, "roundTripTime"));
  const concealed = ratio(num(inbound, "concealedSamples"), num(inbound, "totalSamplesReceived"));
  return {
    samples: (prev?.samples ?? 0) + 1,
    received: defined({
      codec: text(byId(inbound?.codecId)?.mimeType),
      packetsReceived: num(inbound, "packetsReceived"), packetsLost: num(inbound, "packetsLost"),
      jitterMs, jitterMaxMs: max(prev?.received?.jitterMaxMs, jitterMs),
      jitterBufferMs: ms(ratio(num(inbound, "jitterBufferDelay"), emitted)),
      jitterBufferTargetMs: ms(ratio(num(inbound, "jitterBufferTargetDelay"), emitted)),
      concealedPct: concealed === undefined ? undefined : round(concealed * 100, 2),
      insertedForDeceleration: num(inbound, "insertedSamplesForDeceleration"),
      removedForAcceleration: num(inbound, "removedSamplesForAcceleration"),
      levelDbfs: dbfs(num(inbound, "totalAudioEnergy"), num(inbound, "totalSamplesDuration")),
    }),
    playout: defined({
      delayMs: ms(ratio(num(playout, "totalPlayoutDelay"), num(playout, "totalSamplesCount"))),
      synthesizedMs: ms(num(playout, "synthesizedSamplesDuration")),
    }),
    sent: defined({ levelDbfs: dbfs(num(source, "totalAudioEnergy"), num(source, "totalSamplesDuration")),
      codec: text(byId(outbound?.codecId)?.mimeType) }),
    network: defined({
      rttMs, rttMaxMs: max(prev?.network?.rttMaxMs, rttMs),
      candidateType: text(local?.candidateType), protocol: text(local?.protocol), relayProtocol: text(local?.relayProtocol),
      remoteRttMs, remoteRttMaxMs: max(prev?.network?.remoteRttMaxMs, remoteRttMs), fractionLost: num(remote, "fractionLost"),
    }),
  };
}

export function describeMic(track: Pick<MediaStreamTrack, "label" | "getSettings"> | null | undefined): Mic | undefined {
  if (!track) return undefined;
  const settings = track.getSettings() as Record<string, unknown>;
  const flag = (key: string) => typeof settings[key] === "boolean" ? settings[key] as boolean : undefined;
  return defined({
    label: text(track.label), echoCancellation: flag("echoCancellation"), autoGainControl: flag("autoGainControl"),
    noiseSuppression: flag("noiseSuppression"), sampleRate: number(settings.sampleRate), channelCount: number(settings.channelCount),
    latencyMs: ms(number(settings.latency)),
  });
}

type Bytes = { bytes: number; at: number };
export function rtpBytes(stats: StatsLike): { sent?: Bytes; received?: Bytes } {
  const found: { sent?: Bytes; received?: Bytes } = {};
  stats.forEach(stat => {
    const at = number(stat.timestamp);
    if (at === undefined || (stat.kind !== undefined && stat.kind !== "audio")) return;
    const sent = stat.type === "outbound-rtp" ? number(stat.bytesSent) : undefined;
    const received = stat.type === "inbound-rtp" ? number(stat.bytesReceived) : undefined;
    if (sent !== undefined) found.sent ??= { bytes: sent, at };
    if (received !== undefined) found.received ??= { bytes: received, at };
  });
  return found;
}
export const kbps = (first: Bytes | undefined, latest: Bytes | undefined) =>
  first && latest && latest.at > first.at ? round((latest.bytes - first.bytes) * 8 / (latest.at - first.at)) : undefined;

/**
 * Pooled per context, not made per call: Chromium keeps an AnalyserNode that a source ever fed for as long as its context lives
 * (about 300 KB each, disconnected or not), and the console keeps one context for the whole run. Only the sources are per call.
 */
const analyserPools = new WeakMap<BaseAudioContext, AnalyserNode[]>();
export function takeAnalyser(audio: BaseAudioContext): AnalyserNode {
  const pool = analyserPools.get(audio);
  const analyser = pool?.pop() ?? audio.createAnalyser();
  analyser.fftSize = 512;
  return analyser;
}
export function giveBack(audio: BaseAudioContext, analyser: AnalyserNode) {
  let pool = analyserPools.get(audio);
  if (!pool) analyserPools.set(audio, pool = []);
  pool.push(analyser);
}

const TAP_EVERY_MS = 250;
/** 2048 points at 48 kHz: bins about 23 Hz wide, a 43 ms frame, the length of a syllable's vowel. */
const TAP_FFT = 2048;

/** One direction's voice: an analyser on its track, never connected to an output, fed into `spectrum.ts`. */
function voiceTap() {
  type Tap = { track: MediaStreamTrack; audio: AudioContext; source: MediaStreamAudioSourceNode; analyser: AnalyserNode;
    time: Float32Array<ArrayBuffer>; freq: Float32Array<ArrayBuffer> };
  let tap: Tap | undefined;
  const spectrum = createSpectrum();
  const drop = () => {
    if (!tap) return;
    try { tap.source.disconnect(); } catch { }
    giveBack(tap.audio, tap.analyser);
    tap = undefined;
  };
  return {
    spectrum,
    read(track: MediaStreamTrack | null | undefined, context: BaseAudioContext | null | undefined) {
      const audio = context && "createMediaStreamSource" in context ? context as AudioContext : null;
      if (!track || track.readyState === "ended" || !audio || audio.state !== "running") return;
      if (!tap || tap.track !== track || tap.audio !== audio) {
        drop();
        const source = audio.createMediaStreamSource(new MediaStream([track])), analyser = takeAnalyser(audio);
        analyser.fftSize = TAP_FFT;
        analyser.smoothingTimeConstant = 0;
        source.connect(analyser);
        tap = { track, audio, source, analyser, time: new Float32Array(TAP_FFT), freq: new Float32Array(TAP_FFT / 2) };
      }
      tap.analyser.getFloatTimeDomainData(tap.time);
      tap.analyser.getFloatFrequencyData(tap.freq);
      spectrum.add(tap.freq, audio.sampleRate / TAP_FFT, dbfsFromSamples(tap.time));
    },
    close: drop,
  };
}

const EVERY_MS = 5000;

/**
 * `report` is null before the first read came back. `mic` is the track the call really sends from and `context` the softphone's
 * AudioContext, both read on each sample since either may change mid-call. `voice.remote` is the caller's track as it arrives.
 */
export function watchQuality(peer: () => { getStats(): Promise<StatsLike> } | null | undefined,
  mic: () => MediaStreamTrack | null | undefined, context?: () => BaseAudioContext | null | undefined,
  speaker?: () => string | null, voice?: { remote?: () => MediaStreamTrack | null | undefined; chosenMic?: () => string | null }) {
  let summary: AudioReport | null = null, micInfo: Mic | undefined, micDevice: string | undefined;
  let latency: { baseLatencyMs?: number; outputLatencyMs?: number } | undefined;
  let first: ReturnType<typeof rtpBytes> = {}, latest: ReturnType<typeof rtpBytes> = {};
  let devices: MediaDeviceInfo[] = [];
  const sentTap = voiceTap(), receivedTap = voiceTap();
  const started = Date.now();
  const events: DeviceEvent[] = [];
  const note = (what: DeviceEvent["what"], label?: string) => {
    if (events.length < MAX_EVENTS) events.push({ atSec: Math.round((Date.now() - started) / 1000), what, ...(label ? { label: label.slice(0, 200) } : {}) });
  };
  const sample = () => {
    try {
      const track = mic();
      micInfo = describeMic(track) ?? micInfo;
      const id = track?.getSettings().deviceId;
      if (typeof id === "string" && id) micDevice = id;
      const ctx = context?.() as (BaseAudioContext & { baseLatency?: number; outputLatency?: number }) | null | undefined;
      if (ctx) latency = defined({ baseLatencyMs: ms(number(ctx.baseLatency)), outputLatencyMs: ms(number(ctx.outputLatency)) }) ?? latency;
      peer()?.getStats().then(stats => {
        summary = summarise(summary, stats);
        const bytes = rtpBytes(stats);
        first = { sent: first.sent ?? bytes.sent, received: first.received ?? bytes.received };
        latest = { sent: bytes.sent ?? latest.sent, received: bytes.received ?? latest.received };
      }).catch(() => {});
    } catch { }
  };
  let followed: MediaStreamTrack | null = null, lastLabel: string | undefined;
  const onEnded = () => note("mic-ended"), onMute = () => note("mic-muted"), onUnmute = () => note("mic-unmuted");
  const unfollow = () => {
    followed?.removeEventListener?.("ended", onEnded);
    followed?.removeEventListener?.("mute", onMute);
    followed?.removeEventListener?.("unmute", onUnmute);
    followed = null;
  };
  const follow = (track: MediaStreamTrack | null | undefined) => {
    if (!track || track === followed) return;
    unfollow();
    followed = track;
    track.addEventListener?.("ended", onEnded);
    track.addEventListener?.("mute", onMute);
    track.addEventListener?.("unmute", onUnmute);
    const label = text(track.label);
    if (label && lastLabel && label !== lastLabel) note("mic-switched", label);
    lastLabel = label ?? lastLabel;
  };
  const listen = () => {
    try {
      const track = mic();
      follow(track);
      const ctx = context?.();
      sentTap.read(track, ctx);
      receivedTap.read(voice?.remote?.(), ctx);
    } catch { }
  };
  const readDevices = () => {
    try { navigator.mediaDevices.enumerateDevices().then(list => { devices = list; }).catch(() => {}); } catch { }
  };
  const onDevices = () => { note("devices-changed"); readDevices(); };
  readDevices();
  try { navigator.mediaDevices.addEventListener("devicechange", onDevices); } catch { }
  sample();
  listen();
  const timer = setInterval(sample, EVERY_MS), taps = voice ? setInterval(listen, TAP_EVERY_MS) : undefined;
  return {
    stop: () => {
      clearInterval(timer);
      clearInterval(taps);
      unfollow();
      sentTap.close();
      receivedTap.close();
      try { navigator.mediaDevices.removeEventListener("devicechange", onDevices); } catch { }
    },
    report(): AudioReport | null {
      if (!summary) return null;
      try {
        const nav = navigator as Navigator & { connection?: { effectiveType?: unknown; type?: unknown } };
        const outputs = devices.filter(d => d.kind === "audiooutput");
        const id = speaker?.() ?? "default";
        const out = outputs.find(d => d.deviceId === id) ?? outputs.find(d => d.deviceId === "default") ?? outputs[0];
        const output = text(out?.label);
        const input = devices.find(d => d.kind === "audioinput" && d.deviceId === micDevice);
        const micReport = micInfo || voice?.chosenMic ? defined({ ...micInfo,
          bluetooth: micInfo?.label ? BLUETOOTH.test(micInfo.label) : undefined,
          chosen: voice?.chosenMic ? !!voice.chosenMic() : undefined }) : undefined;
        const voiced = (prev: AudioReport["sent"] | AudioReport["received"], shape: object, rate: number | undefined) =>
          defined({ ...prev, ...shape, bitrateKbps: rate });
        return { ...summary,
          sent: voiced(summary.sent, sentTap.spectrum.result(), kbps(first.sent, latest.sent)),
          received: voiced(summary.received, receivedTap.spectrum.result(), kbps(first.received, latest.received)),
          devices: defined({ mic: micReport, output: output ? { label: output, bluetooth: BLUETOOTH.test(output) } : undefined, audioContext: latency,
            sameDevice: input?.groupId && out?.groupId ? input.groupId === out.groupId : undefined }),
          browser: defined({ userAgent: text(nav.userAgent),
            connection: nav.connection ? defined({ effectiveType: text(nav.connection.effectiveType), type: text(nav.connection.type) }) : undefined }),
          ...(events.length ? { events: [...events] } : {}) };
      } catch { return summary; }
    },
  };
}

/** Files a call's report with Cape at its end, without waiting and whatever happens to the page next. */
export function fileAudioReport(interactionId: string, report: AudioReport | null): void {
  if (report) post({ interactionId, report });
}

export function fileEchoReport(report: AudioReport | null): void {
  if (report) post({ test: "echo", report });
}

function post(body: unknown): void {
  try {
    fetch("/api/agent/audio-report", { method: "POST", credentials: "same-origin", keepalive: true,
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
  } catch { }
}
