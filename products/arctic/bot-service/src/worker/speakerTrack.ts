import type { Page } from "playwright";
import type { JoinModule } from "./join/types.js";
import type {
  CsrcAttribution,
  CsrcDomObservation,
  CsrcIdentity,
  CsrcSpeakerDiagnostics,
} from "./csrcSpeaker.js";
import type { ProtoSpeakerAttribution } from "./protoSpeaker.js";

/**
 * Polls the active speaker about once a second, so a finished chunk goes to whoever dominated its window
 * rather than whoever was lit when it ended. Never throws: a failed poll is a null sample.
 */

interface SpeakerSample {
  t: number;
  /** Name read off the speaking tile, or null when none could be read. */
  speaker: string | null;
}

export interface SpeakerTracker {
  /** An unbound id can come with the DOM's label, so later segments rename the same person. */
  attributionBetween: (
    startMs: number,
    endMs: number
  ) => SpeakerAttribution | null;
  /** [startMs, endMs). For callers that do not use speakerId. */
  dominantBetween: (startMs: number, endMs: number) => string | null;
  /** Counts only, never ids or names, so safe to log. */
  diagnostics: (now?: number) => SpeakerTrackerDiagnostics;
  stop: () => void;
}

interface DomSpeakerAttribution {
  speaker: string;
  /** Present when the CSRC resolved an identity before its name. */
  speakerId?: string;
  lane: "dom";
}

type SpeakerAttribution =
  | ProtoSpeakerAttribution
  | CsrcAttribution
  | DomSpeakerAttribution;

/** Asked before the csrc lane, which only infers. Null or a throw falls through. */
interface ProtoSpeakerSource {
  attributionBetween(
    startMs: number,
    endMs: number
  ): ProtoSpeakerAttribution | null;
}

interface CsrcSpeakerSource {
  observeDom(observation: CsrcDomObservation): void;
  attributionBetween(startMs: number, endMs: number): CsrcAttribution | null;
  identityBetween?(
    startMs: number,
    endMs: number
  ): CsrcIdentity | null;
  diagnostics(now?: number): CsrcSpeakerDiagnostics;
}

interface SpeakerTrackerDiagnostics {
  windowsQueried: number;
  protoWindows: number;
  csrcWindows: number;
  identityWindows: number;
  domWindows: number;
  unresolvedWindows: number;
  csrc: CsrcSpeakerDiagnostics | null;
}

/** Fine enough for turns inside a chunk, and cheap per tick. */
const DEFAULT_INTERVAL_MS = 1000;

/** About 5.5h at 2 Hz. By count, not age: a chunk transcribed late still needs its samples. */
const MAX_SAMPLES = 40_000;

/** A tie goes to whoever was seen first in the window. */
export function dominantSpeaker(
  samples: readonly SpeakerSample[],
  startMs: number,
  endMs: number
): string | null {
  const tally = new Map<string, number>();
  for (const s of samples) {
    if (s.speaker == null) continue;
    if (s.t < startMs || s.t >= endMs) continue;
    tally.set(s.speaker, (tally.get(s.speaker) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestN = 0;
  for (const [speaker, n] of tally) {
    if (n > bestN) {
      best = speaker;
      bestN = n;
    }
  }
  return best;
}

function dominantDomAttribution(
  samples: readonly SpeakerSample[],
  startMs: number,
  endMs: number
): DomSpeakerAttribution | null {
  const speaker = dominantSpeaker(samples, startMs, endMs);
  return speaker ? { speaker, lane: "dom" } : null;
}

export interface StartSpeakerTrackerOptions {
  page: Page;
  mod: Pick<JoinModule, "activeSpeaker" | "activeSpeakerObservation">;
  signal: AbortSignal;
  csrc?: CsrcSpeakerSource;
  proto?: ProtoSpeakerSource;
  /** Runs before the CSRC model sees each DOM read, null speakers included. A failure is ignored. */
  onDomObservation?: (observation: CsrcDomObservation) => void;
  /** Runs before either lane is asked. A failure is ignored. */
  onAttributionQuery?: (startMs: number, endMs: number) => void;
  intervalMs?: number;
  now?: () => number;
  /**
   * Once, after `stuckAfter` null reads in a row: otherwise a broken selector is invisible and every line just
   * reads "Speaker". A throw is swallowed.
   */
  onStuck?: () => void | Promise<void>;
  /** Default 25, about 25s of call. */
  stuckAfter?: number;
}

export function startSpeakerTracker(opts: StartSpeakerTrackerOptions): SpeakerTracker {
  const { page, mod, signal } = opts;
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const now = opts.now ?? Date.now;
  const stuckAfter = opts.stuckAfter ?? 25;

  const samples: SpeakerSample[] = [];
  let stopped = false;
  let consecutiveNull = 0;
  let stuckFired = false;
  let pollInFlight = false;
  let windowsQueried = 0;
  let protoWindows = 0;
  let csrcWindows = 0;
  let identityWindows = 0;
  let domWindows = 0;
  let unresolvedWindows = 0;

  const prune = () => {
    const overflow = samples.length - MAX_SAMPLES;
    if (overflow > 0) samples.splice(0, overflow);
  };

  const timer = setInterval(() => {
    if (stopped || signal.aborted || pollInFlight) return;
    pollInFlight = true;
    const t = now();
    // A poll must never throw into the interval.
    const observation = mod.activeSpeakerObservation
      ? mod.activeSpeakerObservation(page).catch(() => null)
      : mod
          .activeSpeaker(page)
          .catch(() => null)
          .then((speaker) => ({
            speaker,
            strategy: "none" as const,
            regionFound: false,
            badgeCount: 0,
            tileCount: 0,
            rosterNameCount: 0,
          }));
    void observation
      .then((read) => {
        if (stopped || signal.aborted) return;
        const speaker = read?.speaker ?? null;
        samples.push({ t, speaker });
        prune();
        if (read) {
          const domObservation: CsrcDomObservation = {
            t,
            speaker,
            strategy: read.strategy,
          };
          try {
            opts.onDomObservation?.(domObservation);
          } catch {
            // Tracing must never affect attribution.
          }
          if (opts.csrc) {
            try {
              opts.csrc.observeDom(domObservation);
            } catch {
              // A bug in the CSRC model must never take down the DOM lane or transcription.
            }
          }
        }
        if (speaker == null) {
          consecutiveNull += 1;
          if (!stuckFired && opts.onStuck && consecutiveNull >= stuckAfter) {
            stuckFired = true;
            void Promise.resolve(opts.onStuck()).catch(() => {});
          }
        } else {
          consecutiveNull = 0;
        }
      })
      .finally(() => {
        pollInFlight = false;
      });
  }, intervalMs);
  (timer as unknown as { unref?: () => void }).unref?.();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
  signal.addEventListener("abort", stop, { once: true });

  const attributionBetween = (
    startMs: number,
    endMs: number
  ): SpeakerAttribution | null => {
    try {
      opts.onAttributionQuery?.(startMs, endMs);
    } catch {
      // Tracing must never affect attribution.
    }
    windowsQueried += 1;
    if (opts.proto) {
      try {
        const proto = opts.proto.attributionBetween(startMs, endMs);
        if (proto) {
          protoWindows += 1;
          identityWindows += 1;
          return proto;
        }
      } catch {
        // Falls through to csrc and the DOM, like a null.
      }
    }
    let identity: CsrcIdentity | null = null;
    if (opts.csrc) {
      try {
        const attributed = opts.csrc.attributionBetween(startMs, endMs);
        if (attributed) {
          csrcWindows += 1;
          identityWindows += 1;
          return attributed;
        }
        identity =
          opts.csrc.identityBetween?.(startMs, endMs) ?? null;
      } catch {
      }
    }
    const fallback = dominantDomAttribution(samples, startMs, endMs);
    if (fallback) {
      domWindows += 1;
      if (identity) {
        identityWindows += 1;
        return { ...fallback, speakerId: identity.speakerId };
      }
      return fallback;
    }
    if (identity) {
      csrcWindows += 1;
      identityWindows += 1;
      return { ...identity, speaker: "Speaker" };
    }
    unresolvedWindows += 1;
    return null;
  };

  return {
    attributionBetween,
    dominantBetween: (startMs, endMs) =>
      attributionBetween(startMs, endMs)?.speaker ?? null,
    diagnostics: (diagnosticNow) => ({
      windowsQueried,
      protoWindows,
      csrcWindows,
      identityWindows,
      domWindows,
      unresolvedWindows,
      csrc: opts.csrc?.diagnostics(diagnosticNow) ?? null,
    }),
    stop,
  };
}
