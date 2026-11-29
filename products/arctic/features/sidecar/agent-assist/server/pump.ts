import "server-only";
import { getMaxTranscriptSeq, getMeetingRefByBotId, getMeetingWorkerContextById, listTranscriptWindow } from "@/lib/db";
import { publish } from "@/lib/live";
import type { TranscriptSegment } from "@/lib/types";
import { isAgentAssistJevEnabled } from "../config";
import { runAssistPass, type AssistCardDraft } from "./ai";
import {
  callTypeAllowsCards,
  JEV_CALL_TYPE_WINDOW_SECONDS,
  loadCallTypePrior,
  resolveCallType,
  type CallType,
} from "./call-type";
import { jevFallbackCode, runJevDecision } from "./decide";
import { loadSpeakerSides, NO_SIDES, type SpeakerSides } from "./roles";
import {
  getAssistState,
  insertAssistCard,
  recentFactIds,
  recordAssistRun,
  setAssistCallType,
  type AssistCardProvider,
  type AssistState,
} from "./store";

/**
 * The Agent Assist fast lane: one guarded realtime pass per meeting at a time,
 * triggered from transcript persistence. The observer queue's in-memory shape
 * in miniature. A trigger never runs a pass inline: it marks the meeting
 * pending and (re)arms one timer, due at the later of
 *   - a short settle after the latest trigger — the bot posts each STT chunk
 *     as several segments serially, and the pass should see the whole chunk;
 *   - the cooldown's end, measured from the last STARTED pass.
 * So a trigger inside the cooldown is remembered, not dropped: it produces
 * exactly one trailing pass when the cooldown expires, and any number of
 * triggers before then collapse into that one pass (latest wins — the pass
 * reads the transcript as it is when it runs).
 *
 * With agent-assist-jev on, the decision is a Jev classify request (./decide)
 * at ~235ms a pass, so the cooldown drops to ASSIST_JEV_COOLDOWN_MS — except
 * right after a pass that had to fall back to the realtime-tier completion
 * (./ai), which keeps that pass's cooldown. Settle, single-in-flight, the
 * stale budget and the disarm checks are identical on both paths.
 *
 * The run caps below are product behaviour: how many passes one meeting gets.
 * Arctic's AI limits and spend are Codefox Admin's (Admin → Usage), not these.
 */

export const ASSIST_COOLDOWN_MS = 30_000;
/** Cooldown after a pass Jev decided: a classify answers in ~235ms. */
export const ASSIST_JEV_COOLDOWN_MS = 5_000;
/**
 * Passes per call. Every pass needs a trigger with new segments and at most
 * one starts per cooldown, so 240 covers two hours of non-stop talk — a
 * 90-120 minute call runs uncapped, and the cap still bounds a stuck loop.
 */
export const ASSIST_RUN_CAP = 240;
/** The same two hours of non-stop talk at the Jev cooldown (1440 passes). */
export const ASSIST_JEV_RUN_CAP = (2 * 60 * 60 * 1000) / ASSIST_JEV_COOLDOWN_MS;

/** The per-call cap in force: it follows the decision path's cooldown. */
export function assistRunCap(): number {
  return isAgentAssistJevEnabled() ? ASSIST_JEV_RUN_CAP : ASSIST_RUN_CAP;
}
export const ASSIST_DEDUPE_MS = 600_000;
/** Quiet time after the latest trigger before the pass reads the window. */
export const ASSIST_SETTLE_MS = 750;
/** A steady trickle of segments may delay a pass by at most this much. */
export const ASSIST_SETTLE_MAX_MS = 3_000;
/**
 * Ceiling from the persist time of the window's newest segment to the card
 * insert; a card that would land later is dropped. Measured from persist, not
 * speech: segments carry only recording-relative seconds (t/tEnd) and the app
 * never learns the capture start's wall clock during the call, so spoken time
 * is not derivable here. The chunked STT pipeline already spends ~20-50s
 * between the words and the persist. The budget is the cooldown plus the
 * model timeout, so a trailing pass for a chunk that landed just after a pass
 * began can still land its card; past it the card answers a moment the call
 * has left. A window already older than that is not sent to the model at all.
 */
export const ASSIST_STALE_MS = 40_000;

const RUN_CAP_CODE = "assist_run_cap";
/** Matches the pass's `transcriptTail` slice in ./ai — fetching more is waste. */
const RECENT_SEGMENT_LIMIT = 40;
/** Persist stamps kept per meeting; a pass only ever needs the newest few. */
const STAMP_LIMIT = 64;

/**
 * Thrown out of the pump's public entries, so the persist hook's log line can
 * carry a diagnosable code and never transcript-derived free text.
 */
export class AssistPumpError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "AssistPumpError";
    this.code = code;
  }
}

interface PumpEntry {
  orgId: string;
  running: boolean;
  /** A trigger arrived that no started pass has covered yet. */
  pending: boolean;
  firstPendingAt: number;
  lastTriggerAt: number;
  lastRunAt: number;
  /** Cooldown measured from lastRunAt: set by how the last pass was decided. */
  cooldownMs: number;
  /** One slot: the due pass, or the idle cleanup once nothing is pending. */
  timer: ReturnType<typeof setTimeout> | null;
  /** [seq, epoch ms the pump first saw it persisted], ascending by seq. */
  stamps: Array<[number, number]>;
}

const pumpEntries = new Map<string, PumpEntry>();
let staleDrops = 0;

function entryFor(meetingId: string, orgId: string): PumpEntry {
  let entry = pumpEntries.get(meetingId);
  if (!entry) {
    entry = {
      orgId,
      running: false,
      pending: false,
      firstPendingAt: 0,
      lastTriggerAt: 0,
      lastRunAt: Number.NEGATIVE_INFINITY,
      cooldownMs: isAgentAssistJevEnabled() ? ASSIST_JEV_COOLDOWN_MS : ASSIST_COOLDOWN_MS,
      timer: null,
      stamps: [],
    };
    pumpEntries.set(meetingId, entry);
  }
  return entry;
}

function forget(meetingId: string): void {
  const entry = pumpEntries.get(meetingId);
  if (entry?.timer) clearTimeout(entry.timer);
  pumpEntries.delete(meetingId);
}

function setTimer(entry: PumpEntry, delayMs: number, run: () => void): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(run, Math.max(0, delayMs));
  // Never hold a process open for a card nobody may be waiting on.
  entry.timer.unref?.();
}

/**
 * Hooks fire in persist order, and each reads the meeting's max seq, so the
 * first stamp at or above a seq is the earliest moment the pump knew that
 * segment existed — within milliseconds of its persist.
 */
function noteStamp(entry: PumpEntry, seq: number, at: number): void {
  const last = entry.stamps[entry.stamps.length - 1];
  if (last && last[0] >= seq) return;
  entry.stamps.push([seq, at]);
  if (entry.stamps.length > STAMP_LIMIT) entry.stamps.shift();
}

function persistedAt(entry: PumpEntry, seq: number): number | null {
  return entry.stamps.find(([stamped]) => stamped >= seq)?.[1] ?? null;
}

/**
 * Error codes only, never free text. A truncated provider reply surfaces as a
 * SyntaxError from JSON.parse whose message embeds model output
 * (transcript-derived text), so it maps to a fixed code; only code-shaped
 * messages pass through (the observer queue's discipline, queue.ts).
 */
export function errorCode(error: unknown, fallback: string): string {
  if (error instanceof SyntaxError) return "assist_output_malformed";
  if (error instanceof Error && /^[\w.-]+(?::[\w.-]+)?$/.test(error.message)) {
    return error.message.slice(0, 64);
  }
  return fallback;
}

/**
 * Flag/armed, fail closed, then the per-call run cap. getAssistState is
 * itself flag- and tenancy-gated and never writes; recordAssistRun creates
 * the session row if arming somehow has not.
 * Returns the state when a pass may proceed; a disarmed meeting's timers go.
 */
async function admit(meetingId: string, orgId: string): Promise<AssistState | null> {
  const state = await getAssistState(meetingId, orgId);
  if (!state?.armed) {
    forget(meetingId);
    return null;
  }
  // Written once — a capped live call keeps triggering on every transcript
  // chunk, and run_count past the cap should stay meaningful.
  if (state.runCount >= assistRunCap()) {
    if (state.lastErrorCode !== RUN_CAP_CODE) {
      await recordAssistRun(meetingId, orgId, { lastErrorCode: RUN_CAP_CODE });
    }
    return null;
  }
  return state;
}

function schedule(meetingId: string, entry: PumpEntry): void {
  // A running pass reschedules itself on completion.
  if (entry.running) return;
  const settleAt = Math.min(
    entry.lastTriggerAt + ASSIST_SETTLE_MS,
    entry.firstPendingAt + ASSIST_SETTLE_MAX_MS,
  );
  const due = Math.max(settleAt, entry.lastRunAt + entry.cooldownMs);
  setTimer(entry, due - Date.now(), () => void fire(meetingId, entry));
}

async function fire(meetingId: string, entry: PumpEntry): Promise<void> {
  entry.timer = null;
  if (entry.running || !entry.pending) return;
  entry.running = true;
  entry.pending = false;
  entry.lastRunAt = Date.now();
  try {
    await runPass(meetingId, entry);
  } catch {
    // runPass records its own code; nothing may escape a timer callback.
  } finally {
    entry.running = false;
  }
  if (pumpEntries.get(meetingId) !== entry) return;
  if (entry.pending) {
    schedule(meetingId, entry);
    return;
  }
  // Idle: once the cooldown lapses the entry holds nothing a fresh one would
  // not, so drop it rather than keep one per meeting ever armed.
  setTimer(entry, entry.lastRunAt + entry.cooldownMs - Date.now(), () => {
    entry.timer = null;
    if (pumpEntries.get(meetingId) === entry && !entry.pending && !entry.running) {
      pumpEntries.delete(meetingId);
    }
  });
}

/**
 * Fire-and-forget guarded entry. `triggerAt` is epoch ms — stamped when the
 * triggering segment persisted — and becomes that segment's clock for card
 * latency. Resolves once the trigger is recorded; the pass runs on the timer.
 */
export async function requestAssistPass(
  meetingId: string,
  orgId: string,
  triggerSeq: number,
  triggerAt: number,
): Promise<void> {
  try {
    if (!(await admit(meetingId, orgId))) return;
    const entry = entryFor(meetingId, orgId);
    noteStamp(entry, triggerSeq, triggerAt);
    const now = Date.now();
    if (!entry.pending) {
      entry.pending = true;
      entry.firstPendingAt = now;
    }
    entry.lastTriggerAt = now;
    schedule(meetingId, entry);
  } catch (error) {
    throw new AssistPumpError(errorCode(error, "assist_pump_failed"));
  }
}

/** Webhook-shaped entry: resolve the bot's meeting, stamp the trigger, delegate. */
export async function requestAssistPassByBotId(botId: string): Promise<void> {
  const triggerAt = Date.now();
  let ref: { id: string; orgId: string } | null;
  let seq: number;
  try {
    ref = await getMeetingRefByBotId(botId);
    if (!ref) return;
    seq = await getMaxTranscriptSeq(ref.id);
  } catch (error) {
    throw new AssistPumpError(errorCode(error, "assist_pump_failed"));
  }
  await requestAssistPass(ref.id, ref.orgId, seq, triggerAt);
}

interface PassDecision {
  draft: AssistCardDraft | null;
  provider: AssistCardProvider | null;
  /** `jev_fallback:<why>` when Jev failed and the realtime-tier pass decided instead. */
  fallbackCode: string | null;
}

/**
 * agent-assist-jev's decision for one pass, or null when the call type is
 * quiet and settled — nothing is sent to any model then. The call type in
 * force is the rep's choice, else a stored Jev reading, else the prior from
 * meeting data; Jev is asked to (re)read it only in the first minutes, and
 * only a sales call gets a card.
 */
async function decideWithJev(
  meetingId: string,
  orgId: string,
  state: AssistState,
  segments: ReadonlyArray<TranscriptSegment & { seq: number }>,
  recentFacts: ReadonlySet<string>,
  sides: SpeakerSides,
  owner: string | undefined,
): Promise<PassDecision | null> {
  const latest = segments[segments.length - 1];
  const transcriptSeconds = latest.tEnd ?? latest.t;
  const stored =
    state.callType && state.callTypeSource ? { callType: state.callType, source: state.callTypeSource } : null;
  // A stored call type outranks the prior, so it is never computed then (its
  // history scan is the costly part). An unreadable prior must not silence a
  // sales call: sales was v1 for all.
  const prior: CallType = stored
    ? stored.callType
    : ((await loadCallTypePrior(meetingId, orgId).catch(() => null)) ?? "sales_discovery");
  const current = resolveCallType({ stored, prior, jev: null, transcriptSeconds });
  const askCallType = current.source !== "user" && transcriptSeconds <= JEV_CALL_TYPE_WINDOW_SECONDS;
  if (!askCallType && !callTypeAllowsCards(current.callType)) return null;
  try {
    const decision = await runJevDecision(segments, recentFacts, sides, { mode: "pass", askCallType, externalUserId: owner });
    const resolved = resolveCallType({ stored, prior, jev: decision.callType, transcriptSeconds });
    if (resolved.changed) await setAssistCallType(meetingId, orgId, resolved.callType, "jev");
    const draft =
      callTypeAllowsCards(resolved.callType) && decision.outcome.kind === "card" ? decision.outcome.draft : null;
    return { draft, provider: "jev", fallbackCode: null };
  } catch (error) {
    const fallbackCode = jevFallbackCode(error);
    if (!fallbackCode) throw error;
    // A quiet call has nothing for the backup to decide either.
    if (!callTypeAllowsCards(current.callType)) return { draft: null, provider: null, fallbackCode };
    const { draft, provider } = await runAssistPass(segments, recentFacts, sides, "pass", owner);
    return { draft, provider, fallbackCode };
  }
}

async function runPass(meetingId: string, entry: PumpEntry): Promise<void> {
  const { orgId } = entry;
  const began = Date.now();
  try {
    // Re-check at run time: the timer may fire long after the trigger, and a
    // disarm or the cap may have landed in between.
    const state = await admit(meetingId, orgId);
    if (!state) return;
    const jev = isAgentAssistJevEnabled();
    entry.cooldownMs = jev ? ASSIST_JEV_COOLDOWN_MS : ASSIST_COOLDOWN_MS;
    // Read through the high-water mark as it is NOW, not a trigger's seq:
    // the whole burst of a chunk, and anything a trailing pass coalesced.
    const throughSeq = await getMaxTranscriptSeq(meetingId);
    const segments = await listTranscriptWindow(meetingId, throughSeq, RECENT_SEGMENT_LIMIT);
    const latest = segments[segments.length - 1];
    if (!latest) return;
    // The window's newest segment is the moment the card answers; its persist
    // stamp is the latency clock. `began` is the fallback only for a segment
    // no hook ever stamped — an under-measure, and never a follow-up reset.
    const clockAt = persistedAt(entry, latest.seq) ?? began;
    const recentFacts = await recentFactIds(meetingId, orgId, ASSIST_DEDUPE_MS);
    // Unresolved sides make the prompt stricter; they never fail the pass.
    const sides: SpeakerSides = await loadSpeakerSides(meetingId, orgId).catch(() => NO_SIDES);
    // Already past the stale budget before the model call: skip the call.
    if (Date.now() - clockAt > ASSIST_STALE_MS) {
      staleDrops += 1;
      console.info(`[agent-assist] stale window skipped (total ${staleDrops})`);
      return;
    }
    // The meeting's owner, whom Admin meters the pass on. Attribution never fails a pass.
    const owner = (await getMeetingWorkerContextById(meetingId).catch(() => null))?.createdBy ?? undefined;
    const decision: PassDecision | null = jev
      ? await decideWithJev(meetingId, orgId, state, segments, recentFacts, sides, owner)
      : { ...(await runAssistPass(segments, recentFacts, sides, "pass", owner)), fallbackCode: null };
    // Quiet call, settled: no model was asked, so there is no run to count.
    if (!decision) return;
    const { draft, provider, fallbackCode } = decision;
    // The realtime-tier pass decided: pace the next one like it.
    if (fallbackCode) entry.cooldownMs = ASSIST_COOLDOWN_MS;
    if (draft) {
      if (Date.now() - clockAt > ASSIST_STALE_MS) {
        staleDrops += 1;
        console.info(`[agent-assist] stale card dropped (total ${staleDrops})`);
      } else if ((await getAssistState(meetingId, orgId))?.armed) {
        // Belt-and-braces with the store's own armed check: a disarm during
        // the model call must not surface a card afterwards.
        const card = await insertAssistCard(meetingId, orgId, {
          factId: draft.factId,
          headline: draft.headline,
          evidence: draft.evidence,
          triggerSeq: latest.seq,
          triggerAt: new Date(clockAt).toISOString(),
          // Newest cited segment persisted → card stored: the settle, the
          // reads and the model call — the whole part of the path this app
          // owns. The STT pipeline before persist is not in it (see
          // ASSIST_STALE_MS).
          latencyMs: Date.now() - clockAt,
          provider,
        });
        // A null insert means tenancy said no or the flag dropped mid-pass;
        // nothing changed, so nobody gets poked.
        if (card) publish(orgId, { topic: "extension", extension: "sidecar", id: meetingId });
      }
    }
    // A fallback that worked still leaves its code on the row, so the status
    // line can say Jev is down; a clean pass clears it.
    await recordAssistRun(meetingId, orgId, { lastRunMs: Date.now() - began, lastErrorCode: fallbackCode });
  } catch (error) {
    // The row is served to every meeting viewer via the GET state, hence
    // codes only. Provider failures must never take the pump down.
    const code = errorCode(error, "assist_provider_failed");
    try {
      await recordAssistRun(meetingId, orgId, { lastRunMs: Date.now() - began, lastErrorCode: code });
    } catch {
      // Even a failing store write may not kill the fast lane.
    }
  }
}
