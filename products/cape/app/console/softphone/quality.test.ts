import { describe, expect, it } from "vitest";
import { describeMic, summarise, type StatsLike } from "./quality";

// CC-44: a call's WebRTC stats, as Chrome reports them, folded into the report the console files.
const report = (...stats: Array<{ id: string; type: string; [key: string]: unknown }>): StatsLike =>
  new Map(stats.map(s => [s.id, s])) as unknown as StatsLike;

const chrome = (patch: { jitter?: number; rtt?: number; remoteRtt?: number } = {}) => report(
  { id: "IT01A", type: "inbound-rtp", kind: "audio", codecId: "CIT01_111", playoutId: "AP", packetsReceived: 5000, packetsLost: 12,
    jitter: patch.jitter ?? 0.004, jitterBufferDelay: 5760, jitterBufferTargetDelay: 3840, jitterBufferEmittedCount: 96000,
    concealedSamples: 4800, totalSamplesReceived: 480000, insertedSamplesForDeceleration: 960, removedSamplesForAcceleration: 480,
    totalAudioEnergy: 0.1, totalSamplesDuration: 100 },
  { id: "CIT01_111", type: "codec", mimeType: "audio/opus" },
  { id: "AP", type: "media-playout", kind: "audio", totalPlayoutDelay: 144_000, totalSamplesCount: 4_800_000, synthesizedSamplesDuration: 0.25 },
  { id: "SA", type: "media-source", kind: "audio", totalAudioEnergy: 1, totalSamplesDuration: 100 },
  { id: "T01", type: "transport", selectedCandidatePairId: "CP2" },
  { id: "CP1", type: "candidate-pair", nominated: true, state: "succeeded", localCandidateId: "L1", currentRoundTripTime: 0.9 },
  { id: "CP2", type: "candidate-pair", nominated: true, state: "succeeded", localCandidateId: "L2", currentRoundTripTime: patch.rtt ?? 0.18 },
  { id: "L1", type: "local-candidate", candidateType: "host", protocol: "udp" },
  { id: "L2", type: "local-candidate", candidateType: "relay", protocol: "udp", relayProtocol: "tcp" },
  { id: "RIA", type: "remote-inbound-rtp", kind: "audio", roundTripTime: patch.remoteRtt ?? 0.2, fractionLost: 0 },
  { id: "OT", type: "outbound-rtp", kind: "audio", packetsSent: 5000 },
);

describe("summarise", () => {
  it("reads what the browser does to the sound, in ms, % and dBFS", () => {
    expect(summarise(null, chrome())).toEqual({
      samples: 1,
      received: { codec: "audio/opus", packetsReceived: 5000, packetsLost: 12, jitterMs: 4, jitterMaxMs: 4, jitterBufferMs: 60, jitterBufferTargetMs: 40,
        concealedPct: 1, insertedForDeceleration: 960, removedForAcceleration: 480, levelDbfs: -30 },
      playout: { delayMs: 30, synthesizedMs: 250 },
      sent: { levelDbfs: -20 },
      // The transport's own pair, not the first nominated one.
      network: { rttMs: 180, rttMaxMs: 180, candidateType: "relay", protocol: "udp", relayProtocol: "tcp", remoteRttMs: 200, remoteRttMaxMs: 200, fractionLost: 0 },
    });
  });

  it("keeps the latest values and carries the maxima across reads", () => {
    const first = summarise(null, chrome({ jitter: 0.025, rtt: 0.212, remoteRtt: 0.3 }));
    const second = summarise(first, chrome({ jitter: 0.005, rtt: 0.157, remoteRtt: 0.2 }));
    expect(second.samples).toBe(2);
    expect(second.received).toMatchObject({ jitterMs: 5, jitterMaxMs: 25 });
    expect(second.network).toMatchObject({ rttMs: 157, rttMaxMs: 212, remoteRttMs: 200, remoteRttMaxMs: 300 });
  });

  it("leaves out what the browser does not give, and falls back to the nominated pair", () => {
    const firefox = report(
      { id: "in", type: "inbound-rtp", kind: "audio", packetsReceived: 10, jitter: 0.002, totalAudioEnergy: 0, totalSamplesDuration: 2 },
      { id: "vid", type: "inbound-rtp", kind: "video", packetsReceived: 999 },
      { id: "p", type: "candidate-pair", nominated: true, state: "succeeded", localCandidateId: "l" },
      { id: "l", type: "local-candidate", candidateType: "srflx", protocol: "udp" },
    );
    // Silence reads as the floor, not -Infinity (which JSON would turn into null).
    expect(summarise(null, firefox)).toEqual({ samples: 1, received: { packetsReceived: 10, jitterMs: 2, jitterMaxMs: 2, levelDbfs: -127 },
      network: { candidateType: "srflx", protocol: "udp" } });
    expect(summarise(null, report())).toEqual({ samples: 1 });
  });
});

describe("describeMic", () => {
  it("names the headset and what the browser did to it", () => {
    const track = { label: "Headset Microphone (Logi USB Headset)", getSettings: () => ({ echoCancellation: true, autoGainControl: true,
      noiseSuppression: false, sampleRate: 48000, channelCount: 1, latency: 0.01, deviceId: "abc" }) };
    expect(describeMic(track)).toEqual({ label: "Headset Microphone (Logi USB Headset)", echoCancellation: true, autoGainControl: true,
      noiseSuppression: false, sampleRate: 48000, channelCount: 1, latencyMs: 10 });
    expect(describeMic(null)).toBeUndefined();
  });
});
