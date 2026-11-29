/**
 * CC-44: what the agent's own browser does to a call's sound. Bastian (Windows, Chrome, a wired USB
 * headset) hears callees faintly and late, yet everything measured at Twilio is clean: no loss on any leg, the callee's
 * voice reaching his browser at a normal level, and a ~1.2 s reply gap that no Twilio-side change moved. What is left is
 * his PC — which devices the call really used, how loud the sound it receives is, and how much delay the jitter buffer
 * and the sound output add — and nothing recorded it. While a call is open the softphone reads the call's WebRTC stats
 * every few seconds (`watchQuality`), keeping the latest and a few maxima, and at its end the console files one report
 * with the call (`fileAudioReport`, `POST /api/agent/audio-report`).
 *
 * Levels are WebRTC's audio energy (true RMS, dBFS): Twilio's own `audio_in`/`audio_out` samples are a log-scale
 * spectral average, not volume. All of it is best-effort: a field the browser does not give is left out, and nothing
 * here may throw into the call or hold it up.
 */

type Stat = { id: string; type: string; [key: string]: unknown };
/** An `RTCStatsReport`, as far as this reads one (a `Map` in the tests). */
export type StatsLike = { forEach(each: (stat: Stat) => void): void; get(id: string): Stat | undefined };
type Mic = { label?: string; echoCancellation?: boolean; autoGainControl?: boolean; noiseSuppression?: boolean; sampleRate?: number;
  channelCount?: number; latencyMs?: number };

export type AudioReport = {
  /** How many stats reads the report is built from (one every `EVERY_MS` of the call). */
  samples: number;
  devices?: { mic?: Mic; output?: { label: string }; audioContext?: { baseLatencyMs?: number; outputLatencyMs?: number } };
  received?: {
    codec?: string; packetsReceived?: number; packetsLost?: number; jitterMs?: number; jitterMaxMs?: number;
    /** The average time a sample waited in the jitter buffer, and the buffer's average target. */
    jitterBufferMs?: number; jitterBufferTargetMs?: number;
    /** Of the samples played, the share that were made up to cover missing audio. */
    concealedPct?: number; insertedForDeceleration?: number; removedForAcceleration?: number;
    /** The whole call's received audio, RMS dBFS (silence included). */
    levelDbfs?: number;
  };
  /** Chrome's `media-playout`: the average delay from the jitter buffer to the sound device, and the silence it made up. */
  playout?: { delayMs?: number; synthesizedMs?: number };
  sent?: { levelDbfs?: number };
  network?: {
    rttMs?: number; rttMaxMs?: number; candidateType?: string; protocol?: string; relayProtocol?: string;
    remoteRttMs?: number; remoteRttMaxMs?: number; fractionLost?: number;
  };
  browser?: { userAgent?: string; connection?: { effectiveType?: string; type?: string } };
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
/** Leaves out what the browser did not give, and a group left with nothing. */
function defined<T extends object>(group: T): T | undefined {
  const kept = Object.entries(group).filter(([, v]) => v !== undefined);
  return kept.length ? Object.fromEntries(kept) as T : undefined;
}

/** One more stats read folded into the call's summary: the latest of every value, and the maxima carried on. */
export function summarise(prev: AudioReport | null, stats: StatsLike): AudioReport {
  const all: Stat[] = [];
  stats.forEach(stat => all.push(stat));
  const find = (type: string) => all.find(s => s.type === type && (s.kind === undefined || s.kind === "audio"));
  const byId = (id: unknown) => typeof id === "string" ? stats.get(id) : undefined;
  const inbound = find("inbound-rtp"), source = find("media-source"), remote = find("remote-inbound-rtp");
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
    sent: defined({ levelDbfs: dbfs(num(source, "totalAudioEnergy"), num(source, "totalSamplesDuration")) }),
    network: defined({
      rttMs, rttMaxMs: max(prev?.network?.rttMaxMs, rttMs),
      candidateType: text(local?.candidateType), protocol: text(local?.protocol), relayProtocol: text(local?.relayProtocol),
      remoteRttMs, remoteRttMaxMs: max(prev?.network?.remoteRttMaxMs, remoteRttMs), fractionLost: num(remote, "fractionLost"),
    }),
  };
}

/** The microphone the call actually took: its name and what the browser did to it (echo cancelling, gain, noise). */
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

/** How often a live call's stats are read: often enough for a short call, rarely enough to cost it nothing. */
const EVERY_MS = 5000;

/**
 * Reads a call's stats from its open until `stop`; `report` is the summary so far with the devices and the browser, or
 * null before the first read came back. `mic` is the track the call really sends from, `context` the softphone's
 * AudioContext (its latencies are the sound device's), both read on each sample since either may change mid-call.
 */
export function watchQuality(peer: () => { getStats(): Promise<StatsLike> } | null | undefined,
  mic: () => Pick<MediaStreamTrack, "label" | "getSettings"> | null | undefined, context?: () => BaseAudioContext | null | undefined,
  speaker?: () => string | null) {
  let summary: AudioReport | null = null, micInfo: Mic | undefined;
  let output: string | undefined, latency: { baseLatencyMs?: number; outputLatencyMs?: number } | undefined;
  const sample = () => {
    try {
      micInfo = describeMic(mic()) ?? micInfo;
      const ctx = context?.() as (BaseAudioContext & { baseLatency?: number; outputLatency?: number }) | null | undefined;
      if (ctx) latency = defined({ baseLatencyMs: ms(number(ctx.baseLatency)), outputLatencyMs: ms(number(ctx.outputLatency)) }) ?? latency;
      peer()?.getStats().then(stats => { summary = summarise(summary, stats); }).catch(() => {});
    } catch { /* best-effort: a read that fails is a sample missed */ }
  };
  try {
    // The sound output the call plays to: the one she picked, else the system's default (on Windows,
    // "Default - …").
    navigator.mediaDevices.enumerateDevices().then(list => {
      const outputs = list.filter(d => d.kind === "audiooutput");
      const id = speaker?.() ?? "default";
      output = text((outputs.find(d => d.deviceId === id) ?? outputs.find(d => d.deviceId === "default") ?? outputs[0])?.label);
    }).catch(() => {});
  } catch { /* no device list here */ }
  sample();
  const timer = setInterval(sample, EVERY_MS);
  return {
    stop: () => clearInterval(timer),
    report(): AudioReport | null {
      if (!summary) return null;
      try {
        const nav = navigator as Navigator & { connection?: { effectiveType?: unknown; type?: unknown } };
        return { ...summary,
          devices: defined({ mic: micInfo, output: output ? { label: output } : undefined, audioContext: latency }),
          browser: defined({ userAgent: text(nav.userAgent),
            connection: nav.connection ? defined({ effectiveType: text(nav.connection.effectiveType), type: text(nav.connection.type) }) : undefined }) };
      } catch { return summary; }
    },
  };
}

/** Files a call's report with Cape at its end, without waiting and whatever happens to the page next. */
export function fileAudioReport(interactionId: string, report: AudioReport | null): void {
  if (report) post({ interactionId, report });
}

/** The same for the console's "Test my headset" echo, which has no call behind it. */
export function fileEchoReport(report: AudioReport | null): void {
  if (report) post({ test: "echo", report });
}

function post(body: unknown): void {
  try {
    fetch("/api/agent/audio-report", { method: "POST", credentials: "same-origin", keepalive: true,
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
  } catch { /* best-effort */ }
}
