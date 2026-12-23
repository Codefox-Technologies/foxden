import type { MeetCsrcPacketBatch } from "./join/meetCsrcCapture.js";
import type { MeetProtoIdentitySnapshot } from "./join/meetProtoIdentity.js";

/**
 * Who spoke, from Meet's own announcements: which stream ids (the CSRC in decimal) are participants, and which
 * device each belongs to. An unannounced contributor is Meet's bridge: counted, never competing. Identity is
 * the device, not the name, so two people with one name stay two speakers. Audio level is only measured and
 * never decides a window.
 */

export interface ProtoSpeakerAttribution {
  /** Opaque: meet:<documentEpoch>:device:<deviceId>. */
  speakerId: string;
  /** "Speaker" until the roster names the device. */
  speaker: string;
  lane: "proto";
  /** The winner's share of announced samples, in (0, 1]. */
  confidence: number;
}

interface ProtoSpeakerDiagnostics {
  announcedStreams: number;
  namedDevices: number;
  samplesRetained: number;
  /** CSRCs never announced: the bridge. */
  unannouncedSources: number;
  attributedWindows: number;
  unresolvedWindows: number;
  pageHealth: MeetProtoIdentitySnapshot["health"] | null;
  // Counts only, not used for attribution. The first four tick only on an attributed window, so divide by
  // attributedWindows for a share.
  lowShareWindows: number;
  quietWinnerWindows: number;
  /** Summing speech-level audio per device would have picked another one. */
  levelOverrides: number;
  /** The winner counts as 0 when it had no speech-level sample. */
  bridgeLouderWindows: number;
  nullLevelSamples: number;
}

export interface ProtoSpeaker {
  observeSnapshot(snapshot: MeetProtoIdentitySnapshot): void;
  observeBatch(batch: MeetCsrcPacketBatch): void;
  attributionBetween(startMs: number, endMs: number): ProtoSpeakerAttribution | null;
  diagnostics(): ProtoSpeakerDiagnostics;
  /**
   * Null: unannounced, or no snapshot yet. The caller must drop that audio, never transcribe it: it duplicates a
   * participant's stream.
   */
  identityForSource(source: number): { deviceId: string } | null;
  /**
   * True when an unresolved source can only be Meet's bridge: every named device but one, the bot itself, has an
   * announced stream. Wrong for a real participant this would lose their words, so it is false as soon as anyone
   * else is unaccounted for.
   */
  unresolvedIsInfrastructure(source: number): boolean;
  /** The same shape attributionBetween gives, so both lanes agree on a speaker. */
  speakerIdForDevice(deviceId: string): string | null;
  /** "Speaker" until the roster names the device. */
  labelForDevice(deviceId: string): string;
  isBound(): boolean;
}

interface SpeechSample {
  /** Epoch ms, the capture's packetAtMs. */
  t: number;
  deviceId: string;
  /** 0 to 1, where 1 is 0 dBov; null when none was sent. */
  level: number | null;
}

interface BridgeSample {
  t: number;
  source: number;
  level: number;
}

interface WindowLevels {
  max: number;
  loudSum: number;
  loudCount: number;
}

/** By count, not age, so a window queried late still finds its samples. */
const MAX_SAMPLES = 40_000;

/** -40 dBov: below it a packet is not counted as speech. Diagnostics only. */
const SPEECH_LEVEL = 0.01;

const LOW_SHARE = 0.6;

/** 6 dB. Two copies of one voice land within a few dB, which must not read as another talker. */
const BRIDGE_LOUDER = 2;

export function createProtoSpeaker(): ProtoSpeaker {
  // A new documentEpoch resets everything: stream ids do not survive a reconnect.
  let documentEpoch: string | null = null;
  const streamToDevice = new Map<string, string>();
  const deviceToName = new Map<string, string>();
  const unannounced = new Set<number>();
  const samples: SpeechSample[] = [];
  // Its own array and cap, so bridge traffic never shortens the announced history.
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

  // Counts only; nothing here reaches the attribution. A winner with no levels is unknown, not quiet.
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
    // Means, not sums: the bridge is on nearly every packet.
    let bridgeSum = 0;
    let bridgeCount = 0;
    for (const sample of bridgeSamples) {
      if (sample.t < startMs || sample.t >= endMs) continue;
      // Announced since: a participant after all.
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
      // The two hooks each make their own random documentEpoch, so they never match: join on stream ids only.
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
      if (streamToDevice.has(String(source))) return false;
      const announcedDevices = new Set(streamToDevice.values());
      if (announcedDevices.size === 0 || deviceToName.size < 2) return false;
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
