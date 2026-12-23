/**
 * Deliberately coarse: Whisper is one blocking POST with no progress to read, so the percentage marks the
 * stage, not a live meter.
 */

export type CallProcessingState =
  | "no_recording" // not connected, or connected with no audio to transcribe
  | "queued" // recording present, transcribe job not started yet
  | "transcribing" // transcribe job in flight
  | "analyzing" // transcript in, AI notes/signals extraction in flight
  | "ready" // transcript (+ analysis, when extraction is on) settled
  | "unavailable"; // transcribe terminally failed/skipped (e.g. expired recording)

export interface CallProcessing {
  state: CallProcessingState;
  /** Coarse, 0 to 100, from the stage; not a live transcription percentage. */
  percent: number;
  /** Null when terminal or idle. */
  etaSeconds: number | null;
}

interface JobSnapshot {
  status: string; // pending | running | failed | dead | done
  attempts: number;
  maxAttempts: number;
  /** ms epoch; in the future while backing off. */
  runAt: number | null;
  /** ms epoch, for the elapsed-time estimate. */
  createdAt: number | null;
}

interface CallProcessingInput {
  connected: boolean;
  hasRecording: boolean;
  hasTranscript: boolean;
  /** The sign that analysis is done (`ai_signals`). */
  hasSignals: boolean;
  signalExtractionOn: boolean;
  transcribeJob: JobSnapshot | null;
  signalsJob: JobSnapshot | null;
  talkTimeSec: number;
  now: number;
  /**
   * The provider sends its own transcript (Cape), so Fennec queues no transcribe job. Absent = Fennec
   * transcribes.
   */
  transcribedBySender?: boolean;
  /** ms epoch: how long a sender's transcript has been due. */
  endedAt?: number | null;
}

/** After this the call reads "unavailable". Cape sends its transcript within minutes. */
const SENDER_TRANSCRIPT_WAIT_MS = 24 * 3_600_000;

/** It will produce nothing more: exhausted, or finished with or without output. */
function isTerminal(job: JobSnapshot | null): boolean {
  return !!job && (job.status === "dead" || job.status === "done");
}

/** A backoff wait, or an estimate from the audio length. */
function etaForTranscribe(job: JobSnapshot, talkTimeSec: number, now: number): number {
  // Waiting on a backoff retry: the time until the next attempt.
  if (job.runAt != null && job.runAt > now) {
    return Math.max(5, Math.round((job.runAt - now) / 1000));
  }
  // Download and Whisper take about 1.5 times the audio plus overhead, minus how long the job has been
  // running.
  const estimate = Math.min(150, Math.max(25, Math.round(talkTimeSec * 1.5 + 25)));
  const started = job.createdAt ?? now;
  const elapsed = Math.max(0, Math.round((now - started) / 1000));
  return Math.max(5, estimate - elapsed);
}

export function deriveCallProcessing(i: CallProcessingInput): CallProcessing {
  // A missed or voicemail dial, or a call with no recording: nothing is processing.
  if (!i.connected || !i.hasRecording) {
    return { state: "no_recording", percent: 100, etaSeconds: null };
  }

  if (i.hasTranscript) {
    // With extraction on, ready means analysis has settled, signalled by `ai_signals`, not `ai_notes`, which
    // can be empty after a good pass. A signals job that finished with nothing, died or was never enqueued is
    // settled too: only a pending or running one is still analyzing.
    if (!i.signalExtractionOn) return { state: "ready", percent: 100, etaSeconds: null };
    const analysisSettled = i.hasSignals || i.signalsJob == null || isTerminal(i.signalsJob);
    if (analysisSettled) return { state: "ready", percent: 100, etaSeconds: null };
    return { state: "analyzing", percent: 85, etaSeconds: 15 };
  }

  if (i.transcribedBySender) {
    // Nothing of Fennec's is in flight. `queued`, not `transcribing`, so the Reports list does not poll every
    // 15 s and reset a player mid-play. Past the wait the call reads unavailable; a late transcript still
    // lands.
    const waited = i.endedAt != null ? i.now - i.endedAt : 0;
    return waited < SENDER_TRANSCRIPT_WAIT_MS
      ? { state: "queued", percent: 20, etaSeconds: null }
      : { state: "unavailable", percent: 100, etaSeconds: null };
  }

  const job = i.transcribeJob;
  if (!job) {
    // A recording but no transcribe job: it will not advance on its own, so the UI must not treat it as in
    // flight.
    return { state: "queued", percent: 20, etaSeconds: null };
  }
  // `dead` is retries exhausted; `done` with no transcript is a terminal skip. No transcript is coming.
  if (job.status === "dead" || job.status === "done") {
    return { state: "unavailable", percent: 100, etaSeconds: null };
  }
  // pending, running, or failed with retries left: still in flight.
  const running = job.status === "running";
  return {
    state: "transcribing",
    percent: running ? 60 : 40,
    etaSeconds: etaForTranscribe(job, i.talkTimeSec, i.now),
  };
}
