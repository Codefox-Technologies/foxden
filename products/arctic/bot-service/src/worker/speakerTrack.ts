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
 * Active-speaker tracking. The meeting UI already shows who is speaking (the
 * tile highlights) and the person's name is on that tile — so the most reliable
 * signal for transcript attribution is the UI itself, read frequently.
 *
 * Why a background poller instead of a single read per chunk: the transcription
 * loop finishes a 15s audio chunk and asks "who spoke?" once, at that instant —
 * so whoever happened to be highlighted then got tagged with the whole 15s, even
 * though a window that long usually has several speakers. This samples the active
 * speaker every ~1s and keeps a short timeline, so a finished chunk is attributed
 * to whoever actually dominated ITS wall-clock window (see `dominantBetween`).
 *
 * Never throws: a poll that fails (page mid-navigation, evaluate rejected) just
 * records a null sample and the loop keeps ticking — a scrape miss must degrade
 * to the "Speaker" fallback, never tear down transcription.
 */

export interface SpeakerSample {
  /** Wall-clock ms (Date.now()) when the sample was taken. */
  t: number;
  /** Name read off the speaking tile, or null when none could be read. */
  speaker: string | null;
}

export interface SpeakerTracker {
  /**
   * Best attribution over the window. A confidently bound CSRC supplies both
   * id and label; an unbound measured id can accompany the historical DOM
   * label so later segments retroactively name the same participant.
   */
  attributionBetween: (
    startMs: number,
    endMs: number
  ) => SpeakerAttribution | null;
  /**
   * Most-covered speaker over the wall-clock window [startMs, endMs). The
   * transcription loop maps a chunk index to its window and calls this once the
   * chunk is finished, by which point the window is fully sampled. Kept as a
   * name-only compatibility view for callers that have not adopted speakerId.
   */
  dominantBetween: (startMs: number, endMs: number) => string | null;
  /** Count-only lane health. Safe to log: it never contains ids or names. */
  diagnostics: (now?: number) => SpeakerTrackerDiagnostics;
  /** Stop polling. Idempotent. */
  stop: () => void;
}

export interface DomSpeakerAttribution {
  speaker: string;
  /** Present when CSRC resolved identity before its display-name binding. */
  speakerId?: string;
  lane: "dom";
}

export type SpeakerAttribution =
  | ProtoSpeakerAttribution
  | CsrcAttribution
  | DomSpeakerAttribution;

/**
 * Deterministic Meet-protobuf identity lane (Phase 4). Consulted before the
 * inferential csrc lane: an announced-stream lookup can't be out-argued by a
 * classifier. Advisory like every lane — null or a throw falls through.
 */
export interface ProtoSpeakerSource {
  attributionBetween(
    startMs: number,
    endMs: number
  ): ProtoSpeakerAttribution | null;
}

/**
 * Structural seam kept deliberately smaller than the concrete model. Tests and
 * non-Meet platforms do not need to construct the CSRC implementation.
 */
export interface CsrcSpeakerSource {
  observeDom(observation: CsrcDomObservation): void;
  attributionBetween(startMs: number, endMs: number): CsrcAttribution | null;
  identityBetween?(
    startMs: number,
    endMs: number
  ): CsrcIdentity | null;
  diagnostics(now?: number): CsrcSpeakerDiagnostics;
}

export interface SpeakerTrackerDiagnostics {
  windowsQueried: number;
  protoWindows: number;
  csrcWindows: number;
  identityWindows: number;
  domWindows: number;
  unresolvedWindows: number;
  csrc: CsrcSpeakerDiagnostics | null;
}

/** Default poll cadence — fine-grained enough to catch turn-taking inside a 15s
 * chunk, coarse enough that the per-tick `page.evaluate` is negligible. */
const DEFAULT_INTERVAL_MS = 1000;

/** Hard cap on retained samples (1-2 per second). 40000 ≈ 5.5h at 2 Hz, longer than any
 * real meeting, so a chunk queried late (transcription backed up on a saturated
 * box) still finds the samples covering its window, while memory stays bounded
 * (each sample is a tiny `{ t, speaker }`). Prune by COUNT, not wall-clock age:
 * a time-based TTL could drop samples an old-but-still-pending chunk needs. */
const MAX_SAMPLES = 40_000;

/**
 * Pure: the most-covered speaker among non-null samples in [startMs, endMs).
 * Ties resolve to whichever speaker was seen first in the window (deterministic).
 * Extracted so the windowing logic is unit-tested without a live page.
 */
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
  // Map preserves insertion order, so the first-inserted key wins a tie.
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

/** Pure DOM fallback view used by the hybrid tracker and its unit tests. */
export function dominantDomAttribution(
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
  /**
   * Optional high-resolution Meet lane. It is advisory: any ambiguity, missing
   * binding or unhealthy capture returns null and the DOM timeline still wins.
   */
  csrc?: CsrcSpeakerSource;
  /** Optional deterministic protobuf identity lane, consulted before csrc. */
  proto?: ProtoSpeakerSource;
  /**
   * Best-effort observation hook for privacy-safe tracing. Runs immediately
   * before the optional CSRC model sees every successful DOM read, including a
   * read whose speaker is null. A hook failure is ignored.
   */
  onDomObservation?: (observation: CsrcDomObservation) => void;
  /**
   * Best-effort hook fired before attribution evaluates either lane. A hook
   * failure is ignored.
   */
  onAttributionQuery?: (startMs: number, endMs: number) => void;
  /** Override the poll cadence (tests). Defaults to ~1s. */
  intervalMs?: number;
  /** Injected clock (tests). Defaults to Date.now. */
  now?: () => number;
  /**
   * Fired ONCE, after `stuckAfter` consecutive null reads, so the caller can log
   * why attribution is stuck and try to recover (re-enable captions). Without
   * this, a broken caption/tile selector is invisible: every line just quietly
   * reads "Speaker" and nothing says why. Best-effort; a throw is swallowed.
   */
  onStuck?: () => void | Promise<void>;
  /** Consecutive null samples before `onStuck` fires. Default 25 (~25s of call). */
  stuckAfter?: number;
}

export function startSpeakerTracker(opts: StartSpeakerTrackerOptions): SpeakerTracker {
  const { page, mod, signal } = opts;
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  const now = opts.now ?? Date.now;
  const stuckAfter = opts.stuckAfter ?? 25;

  const samples: SpeakerSample[] = [];
  let stopped = false;
  // Consecutive null reads, and whether we've already fired the one-shot
  // stuck-diagnostic — so a whole call with no attribution logs exactly once.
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
    // Keep the newest MAX_SAMPLES; drop the oldest overflow in place.
    const overflow = samples.length - MAX_SAMPLES;
    if (overflow > 0) samples.splice(0, overflow);
  };

  const timer = setInterval(() => {
    if (stopped || signal.aborted || pollInFlight) return;
    pollInFlight = true;
    const t = now();
    // A poll must never throw into the interval; a failed read is a null sample.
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
            // Tracing is advisory and must never affect attribution.
          }
          if (opts.csrc) {
            try {
              opts.csrc.observeDom(domObservation);
            } catch {
              // CSRC attribution is optional. A model bug must never take down the
              // proven DOM lane or the transcription loop.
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
  // Don't keep the process alive on this timer alone.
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
      // Tracing is advisory and must never affect attribution.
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
        // Advisory lane: fall through to csrc/DOM exactly like a null.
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
        // Fall through to the DOM lane.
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
