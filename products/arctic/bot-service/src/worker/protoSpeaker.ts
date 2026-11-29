import type { MeetCsrcPacketBatch } from "./join/meetCsrcCapture.js";
import type { MeetProtoIdentitySnapshot } from "./join/meetProtoIdentity.js";

/**
 * Phase 4 attribution core: resolve "who spoke in this window" from Meet's own
 * announcements instead of statistical inference.
 *
 * The protobuf lane (join/meetProtoIdentity.ts) says which stream ids are real
 * participants' audio (streamId == CSRC in decimal) and which device each
 * belongs to. Packets from the existing CSRC capture are then just looked up:
 * an announced contributor is a speech sample for its device; an unannounced
 * contributor is infrastructure — Meet's shared "bridge" source — and is
 * counted but never competes. This is the deterministic replacement for the
 * shared-source classifier.
 *
 * Identity is the device, not the display name, so two same-named devices stay
 * two speakers and a late-arriving roster name rebinds the same opaque id.
 *
 * Audio level is measured but never decides a window: the level counters in
 * diagnostics() are shadow evidence for whether level weighting would change
 * who a line is given to, and attributionBetween's answer does not read them.
 */

export interface ProtoSpeakerAttribution {
  /** Opaque within-call identity: meet:<documentEpoch>:device:<deviceId>. */
  speakerId: string;
  /** Late-bound display label; "Speaker" until the roster names the device. */
  speaker: string;
  lane: "proto";
  /** Winning device's share of announced samples in the window, in (0, 1]. */
  confidence: number;
}

export interface ProtoSpeakerDiagnostics {
  announcedStreams: number;
  namedDevices: number;
  samplesRetained: number;
  /** Distinct CSRCs seen in packets but never announced — the bridge lane. */
  unannouncedSources: number;
  attributedWindows: number;
  unresolvedWindows: number;
  /** Page-side counters from the latest snapshot — which stage is alive. */
  pageHealth: MeetProtoIdentitySnapshot["health"] | null;
  // Shadow level counters, counts only. The first four tick only on an
  // attributed window, so each divided by attributedWindows is a share.
  /** The winner held under LOW_SHARE of the window's announced samples. */
  lowShareWindows: number;
  /** The winner's loudest sample in the window was under SPEECH_LEVEL. */
  quietWinnerWindows: number;
  /** Summing speech-level audio per device would have picked another one. */
  levelOverrides: number;
  /** The bridge's mean speech level was over BRIDGE_LOUDER times the
   * winner's (taken as 0 when the winner had no speech-level sample). */
  bridgeLouderWindows: number;
  /** Contributor samples, announced or not, that arrived with no level. */
  nullLevelSamples: number;
}

export interface ProtoSpeaker {
  observeSnapshot(snapshot: MeetProtoIdentitySnapshot): void;
  observeBatch(batch: MeetCsrcPacketBatch): void;
  attributionBetween(startMs: number, endMs: number): ProtoSpeakerAttribution | null;
  diagnostics(): ProtoSpeakerDiagnostics;
  /** Announced-stream lookup for the participant-audio lane (Phase 3).
   * Null = unannounced (bridge/infrastructure) or no snapshot yet — the
   * caller must DROP that audio, never transcribe it (it duplicates a
   * participant's stream). */
  identityForSource(source: number): { deviceId: string } | null;
  /**
   * True when an UNRESOLVED contributing source cannot be a participant we
   * are failing to hear, and is therefore Meet's own bridge/infrastructure
   * mix. The test is "is everyone accounted for": every named device in the
   * roster except one has an announced audio stream. The exception is the bot
   * itself, which is always in the roster and never sends us inbound audio.
   *
   * This matters because the bridge is a single source that carries a copy of
   * the whole call (measured: 953 frames from one CSRC in a 130s call, 596 of
   * them loud). Treating it as "might be someone we can't hear" keeps the
   * lane's coverage unprovable forever, so the chunk loop never yields and
   * every second is transcribed twice. Treating a genuine unannounced
   * PARTICIPANT that way would instead lose their words — hence the roster
   * test, which goes conservative the moment anyone is unaccounted for.
   */
  unresolvedIsInfrastructure(source: number): boolean;
  /** Same id shape attributionBetween emits, so both lanes key one speaker. */
  speakerIdForDevice(deviceId: string): string | null;
  /** Late-bound display label; "Speaker" until the roster names the device. */
  labelForDevice(deviceId: string): string;
  /** True once ≥1 announced stream exists in the current document epoch. */
  isBound(): boolean;
}

interface SpeechSample {
  /** Epoch ms of the packet (capture's packetAtMs — same clock as windows). */
  t: number;
  deviceId: string;
  /** Chrome's audioLevel, 0..1 with 1 = 0 dBov; null when none was sent. */
  level: number | null;
}

/** A speech-level packet from a source Meet never announced (the bridge). */
interface BridgeSample {
  t: number;
  source: number;
  level: number;
}

/** Per device in one window, from its samples that carried a level. */
interface WindowLevels {
  max: number;
  loudSum: number;
  loudCount: number;
}

/** Same bound and rationale as the DOM tracker: prune by COUNT, not age, so a
 * late-queried window still finds its samples while memory stays bounded. */
const MAX_SAMPLES = 40_000;

/** -40 dBov in audioLevel's linear scale: a conventional floor under which a
 * packet is not counted as speech. Read by the shadow counters only. */
const SPEECH_LEVEL = 0.01;

/** A winner with less than this share of its window's announced samples. */
const LOW_SHARE = 0.6;

/** How many times the winner's mean level the bridge's must reach (6 dB) to
 * count as louder. Two copies of one voice land within a few dB of each other;
 * this margin keeps that from reading as a different talker. */
const BRIDGE_LOUDER = 2;

export function createProtoSpeaker(): ProtoSpeaker {
  // Identity scope: one Meet document. A new documentEpoch (page navigation)
  // resets everything — stream ids do not survive a reconnect.
  let documentEpoch: string | null = null;
  const streamToDevice = new Map<string, string>();
  const deviceToName = new Map<string, string>();
  const unannounced = new Set<number>();
  const samples: SpeechSample[] = [];
  // Its own array under its own cap, so bridge traffic never shortens the
  // announced history attribution reads.
  const bridgeSamples: BridgeSample[] = [];
  let pageHealth: MeetProtoIdentitySnapshot["health"] | null = null;
  let attributedWindows = 0;
  let unresolvedWindows = 0;
  let lowShareWindows = 0;
  let quietWinnerWindows = 0;
  let levelOverrides = 0;
  let bridgeLouderWindows = 0;
  let nullLevelSamples = 0;

  const reset = (epoch: string): void => {
    documentEpoch = epoch;
    streamToDevice.clear();
    deviceToName.clear();
    unannounced.clear();
    samples.length = 0;
    bridgeSamples.length = 0;
  };

  // Shadow measurement for an attributed window. Counts only; nothing here
  // reaches the attribution. A winner whose every level was null is unknown,
  // not quiet, so it moves neither the quiet nor the bridge counter.
  const countLevels = (
    winner: string,
    share: number,
    levels: Map<string, WindowLevels>,
    startMs: number,
    endMs: number
  ): void => {
    if (share < LOW_SHARE) lowShareWindows += 1;
    let loudest: string | null = null;
    let loudestSum = 0;
    for (const [deviceId, entry] of levels) {
      if (entry.loudSum > loudestSum) {
        loudest = deviceId;
        loudestSum = entry.loudSum;
      }
    }
    if (loudest !== null && loudest !== winner) levelOverrides += 1;
    const own = levels.get(winner);
    if (!own) return;
    if (own.max < SPEECH_LEVEL) quietWinnerWindows += 1;
    // Means, not sums: the bridge rides on nearly every packet, so a sum
    // would call it louder whenever it simply outnumbers the winner.
    let bridgeSum = 0;
    let bridgeCount = 0;
    for (const sample of bridgeSamples) {
      if (sample.t < startMs || sample.t >= endMs) continue;
      // Announced since it was stored: a participant, not the bridge.
      if (streamToDevice.has(String(sample.source))) continue;
      bridgeSum += sample.level;
      bridgeCount += 1;
    }
    const ownMean = own.loudCount > 0 ? own.loudSum / own.loudCount : 0;
    if (bridgeCount > 0 && bridgeSum / bridgeCount > BRIDGE_LOUDER * ownMean) {
      bridgeLouderWindows += 1;
    }
  };

  return {
    observeSnapshot(snapshot) {
      if (snapshot.documentEpoch !== documentEpoch) reset(snapshot.documentEpoch);
      pageHealth = snapshot.health;
      for (const stream of snapshot.audioStreams) {
        streamToDevice.set(stream.streamId, stream.deviceId);
        unannounced.delete(Number(stream.streamId));
      }
      for (const user of snapshot.users) deviceToName.set(user.deviceId, user.name);
    },

    observeBatch(batch) {
      // The capture hook and the identity hook are separate init scripts, each
      // minting its own random documentEpoch — they never match, so stream ids
      // are the only valid join key. A stale batch's CSRCs simply miss the
      // announced map; announcements reset on a new identity epoch anyway.
      for (const group of batch.packets) {
        for (const contributor of group.contributors) {
          const level = contributor.audioLevel;
          if (level === null) nullLevelSamples += 1;
          const deviceId = streamToDevice.get(String(contributor.source));
          if (!deviceId) {
            unannounced.add(contributor.source);
            if (level !== null && level >= SPEECH_LEVEL) {
              bridgeSamples.push({ t: group.packetAtMs, source: contributor.source, level });
            }
            continue;
          }
          samples.push({ t: group.packetAtMs, deviceId, level });
        }
      }
      const overflow = samples.length - MAX_SAMPLES;
      if (overflow > 0) samples.splice(0, overflow);
      const bridgeOverflow = bridgeSamples.length - MAX_SAMPLES;
      if (bridgeOverflow > 0) bridgeSamples.splice(0, bridgeOverflow);
    },

    attributionBetween(startMs, endMs) {
      const tally = new Map<string, number>();
      const levels = new Map<string, WindowLevels>();
      let total = 0;
      for (const sample of samples) {
        if (sample.t < startMs || sample.t >= endMs) continue;
        tally.set(sample.deviceId, (tally.get(sample.deviceId) ?? 0) + 1);
        total += 1;
        if (sample.level === null) continue;
        const entry = levels.get(sample.deviceId) ?? { max: 0, loudSum: 0, loudCount: 0 };
        entry.max = Math.max(entry.max, sample.level);
        if (sample.level >= SPEECH_LEVEL) {
          entry.loudSum += sample.level;
          entry.loudCount += 1;
        }
        levels.set(sample.deviceId, entry);
      }
      let bestDevice: string | null = null;
      let bestCount = 0;
      for (const [deviceId, count] of tally) {
        if (count > bestCount) {
          bestDevice = deviceId;
          bestCount = count;
        }
      }
      if (!bestDevice || !documentEpoch) {
        unresolvedWindows += 1;
        return null;
      }
      attributedWindows += 1;
      countLevels(bestDevice, bestCount / total, levels, startMs, endMs);
      return {
        speakerId: `meet:${documentEpoch}:device:${bestDevice}`,
        speaker: deviceToName.get(bestDevice) || "Speaker",
        lane: "proto",
        confidence: bestCount / total,
      };
    },

    unresolvedIsInfrastructure(source) {
      if (streamToDevice.has(String(source))) return false; // it resolves; not our case
      const announcedDevices = new Set(streamToDevice.values());
      // Need a real roster and at least one announced stream before this
      // judgement means anything — early in a join both are empty.
      if (announcedDevices.size === 0 || deviceToName.size < 2) return false;
      // At most one named device may lack a stream: the bot itself.
      return deviceToName.size - announcedDevices.size <= 1;
    },

    identityForSource(source) {
      const deviceId = streamToDevice.get(String(source));
      return deviceId && documentEpoch ? { deviceId } : null;
    },

    speakerIdForDevice(deviceId) {
      return documentEpoch ? `meet:${documentEpoch}:device:${deviceId}` : null;
    },

    labelForDevice(deviceId) {
      return deviceToName.get(deviceId) || "Speaker";
    },

    isBound() {
      return documentEpoch !== null && streamToDevice.size > 0;
    },

    diagnostics() {
      return {
        announcedStreams: streamToDevice.size,
        namedDevices: deviceToName.size,
        samplesRetained: samples.length,
        unannouncedSources: unannounced.size,
        attributedWindows,
        unresolvedWindows,
        pageHealth,
        lowShareWindows,
        quietWinnerWindows,
        levelOverrides,
        bridgeLouderWindows,
        nullLevelSamples,
      };
    },
  };
}
