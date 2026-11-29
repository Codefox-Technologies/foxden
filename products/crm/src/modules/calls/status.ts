/**
 * Derive a call's transcription/analysis progress from what we actually know —
 * the `calls` row plus its `call.transcribe` and `call.extract_signals` outbox
 * jobs. It is deliberately COARSE and stage-based: Whisper is a single blocking
 * POST with no sub-progress to read, so the percentage marks which stage we're
 * in, not a live decode meter. The point is to answer "is this call still
 * processing, done, or stuck?" on the Reports list so nobody has to open
 * Settings → Webhooks to find out.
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
  /** Coarse, stage-derived progress 0..100 — NOT a live Whisper percentage. */
  percent: number;
  /** Rough seconds remaining for in-flight states; null when terminal/idle. */
  etaSeconds: number | null;
}

/** The subset of an outbox job that drives the status. */
export interface JobSnapshot {
  status: string; // pending | running | failed | dead | done
  attempts: number;
  maxAttempts: number;
  /** Next-attempt time (ms epoch) — set to a future time while backing off. */
  runAt: number | null;
  /** When the job was enqueued (ms epoch), for the elapsed-time estimate. */
  createdAt: number | null;
}

export interface CallProcessingInput {
  connected: boolean;
  /** Whether there is audio to transcribe (a recording/transcript URL). */
  hasRecording: boolean;
  hasTranscript: boolean;
  /** The analysis done-marker: structured signals were extracted (`ai_signals`). */
  hasSignals: boolean;
  /** Whether the AI notes/signals stage runs (CALL_SIGNAL_EXTRACTION). */
  signalExtractionOn: boolean;
  /** The `call.transcribe` job for this call, if one exists. */
  transcribeJob: JobSnapshot | null;
  /** The `call.extract_signals` job for this call, if one exists. */
  signalsJob: JobSnapshot | null;
  talkTimeSec: number;
  now: number;
  /**
   * The provider sends its own transcript (Cape's `call.analyzed`), so Fennec queues no transcribe job and the
   * backfill skips the call. Review F6 M-2. Absent = Fennec transcribes (CloudTalk).
   */
  transcribedBySender?: boolean;
  /** When the call ended (ms epoch): how long a sender's transcript has been due. */
  endedAt?: number | null;
}

/** How long a sender's transcript is waited for before the call reads "unavailable". Cape sends it within minutes. */
const SENDER_TRANSCRIPT_WAIT_MS = 24 * 3_600_000;

/** A job that will produce nothing more — exhausted, or finished (with or without output). */
function isTerminal(job: JobSnapshot | null): boolean {
  return !!job && (job.status === "dead" || job.status === "done");
}

/** Rough seconds until a transcript lands: a backoff wait, or an audio-length estimate. */
function etaForTranscribe(job: JobSnapshot, talkTimeSec: number, now: number): number {
  // Waiting on a backoff retry → time until the next attempt is the honest ETA.
  if (job.runAt != null && job.runAt > now) {
    return Math.max(5, Math.round((job.runAt - now) / 1000));
  }
  // Otherwise estimate from audio length (download + Whisper ≈ 1.5× realtime plus
  // overhead), minus however long the job has already been running.
  const estimate = Math.min(150, Math.max(25, Math.round(talkTimeSec * 1.5 + 25)));
  const started = job.createdAt ?? now;
  const elapsed = Math.max(0, Math.round((now - started) / 1000));
  return Math.max(5, estimate - elapsed);
}

export function deriveCallProcessing(i: CallProcessingInput): CallProcessing {
  // Nothing to transcribe: a missed/voicemail dial, or a manually-logged /
  // recording-disabled call. Not "processing".
  if (!i.connected || !i.hasRecording) {
    return { state: "no_recording", percent: 100, etaSeconds: null };
  }

  if (i.hasTranscript) {
    // Transcript is in. When notes/signals extraction is off, the transcript is
    // the deliverable. When it's on, we're "ready" once analysis has SETTLED —
    // signalled by `ai_signals`, NOT `ai_notes` (a successful pass can legitimately
    // produce empty notes). "Settled" also covers a signals job that finished
    // producing nothing (gateway off / thin transcript) or died, and the case
    // where no signals job was ever enqueued — none of which should hang on
    // "analyzing". Only a live (pending/running) signals job is still analyzing.
    if (!i.signalExtractionOn) return { state: "ready", percent: 100, etaSeconds: null };
    const analysisSettled = i.hasSignals || i.signalsJob == null || isTerminal(i.signalsJob);
    if (analysisSettled) return { state: "ready", percent: 100, etaSeconds: null };
    return { state: "analyzing", percent: 85, etaSeconds: 15 };
  }

  if (i.transcribedBySender) {
    // Nothing of Fennec's is in flight: the transcript is queued at the sender. `queued`, not `transcribing`, so the
    // Reports list does not poll every 15 s (and reset a player mid-play) for a text that arrives as a webhook. Past
    // the wait the sender has given up, and the call says so rather than queued for ever; a late transcript still lands.
    const waited = i.endedAt != null ? i.now - i.endedAt : 0;
    return waited < SENDER_TRANSCRIPT_WAIT_MS
      ? { state: "queued", percent: 20, etaSeconds: null }
      : { state: "unavailable", percent: 100, etaSeconds: null };
  }

  const job = i.transcribeJob;
  if (!job) {
    // Recording present but no transcribe job — e.g. ingested before STT was
    // configured. Sits queued until a backfill/enqueue picks it up (it will NOT
    // advance on its own, so the UI must not treat this as actively in flight).
    return { state: "queued", percent: 20, etaSeconds: null };
  }
  // `dead` = retries exhausted; `done` with no transcript = a terminal skip
  // (expired/unauthorised/non-audio recording). Both mean no transcript is coming.
  if (job.status === "dead" || job.status === "done") {
    return { state: "unavailable", percent: 100, etaSeconds: null };
  }
  // pending / running / failed-with-retries-left → still in flight.
  const running = job.status === "running";
  return {
    state: "transcribing",
    percent: running ? 60 : 40,
    etaSeconds: etaForTranscribe(job, i.talkTimeSec, i.now),
  };
}
