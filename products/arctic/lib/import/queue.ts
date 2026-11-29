import "server-only";
import { access, rename, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { generateTitleAndRecap } from "../anthropic";
import { correctionLlmConfig } from "../corrections-config";
import { runCorrectionPass } from "../corrections-run";
import { getMeetingById, listPendingImportIds, listUploadingImports, swapTranscriptSegments, upsertMeeting } from "../db";
import { ProviderApiError } from "@codefox/shared/integrations/errors";
import { DriveFileError, DriveNotConnectedError, driveAccessToken, driveFailure } from "./drive";
import { driveDownload } from "@codefox/shared/integrations/google-api";
import { enqueueEnhance } from "../enhance-queue";
import { publish } from "../live";
import { withAiPrincipal } from "../playground-limits";
import { attributeFullTranscript } from "../retranscribe-attribute";
import { announceMeetingEnded } from "../suite-events";
import type { Meeting, MeetingImport, TranscriptSegment } from "../types";
import { IMPORT_MAX_BYTES, IMPORT_MAX_DURATION_SEC } from "./contract";
import { downloadDirect, downloadHosted, ImportFetchError, saveStream } from "./download";
import { convertForTranscription, MediaError, probeMedia } from "./media";
import {
  ensureMeetingDir,
  FAILED_UPLOAD_KEEP_MS,
  meetingDir,
  removeMeetingDir,
  ScratchSpaceError,
  uploadFilePath,
} from "./scratch";
import { classifyImportUrl } from "./sources";
import { ImportTranscribeError, transcribeImportAudio } from "./transcribe";

/**
 * In-process queue for the recording import: a structural twin of the
 * re-transcribe and enhance queues (the meeting row is the queue, state lives
 * on `Meeting.import`, boot recovery re-enqueues what a restart left in
 * flight), not the suite's shared outbox. Up to two imports run at once so the
 * next one downloads while the current one transcribes, and a mutex lets only
 * one reach the speech-to-text server. Every state change is stamped on the
 * meeting and published, so an open dialog and the meeting list watch it move.
 *
 * Person-facing words go in `import.error`; what went wrong underneath goes to
 * the console only.
 */

const MAX_RUNNING = 2;
/** One automatic retry for a failure worth it, a little after the first. */
const RETRY: RetryPolicy = { baseMs: 20_000, capMs: 120_000, jitter: 0.2, maxAttempts: 2 };
/** `uploading` older than this is an abandoned upload. */
const UPLOAD_ABANDONED_MS = FAILED_UPLOAD_KEEP_MS;

export const UPLOAD_INTERRUPTED = "The upload was interrupted. Upload the file again.";
const NO_AUDIO = "This file has no audio track, so there is nothing to transcribe.";
const NO_SPEECH = "No speech was found in this recording.";
const TOO_LONG = `This recording is longer than ${Math.round(IMPORT_MAX_DURATION_SEC / 3600)} hours, which is the most one import takes.`;
const GENERIC_FAILURE = "The import failed. Try again in a moment.";

interface QueueState {
  pending: string[];
  running: Set<string>;
  controllers: Map<string, AbortController>;
  retried: Set<string>;
  /** Jobs waiting out the delay before their one automatic retry. */
  waiting: Map<string, ReturnType<typeof setTimeout>>;
  /** Tail of the transcription mutex. */
  transcribeTail: Promise<void>;
}

// globalThis so dev hot-reload and route-bundle duplication share one queue
// (the same pattern as lib/enhance-queue.ts).
const globalForImport = globalThis as unknown as { __importQueue?: QueueState };
function q(): QueueState {
  return (globalForImport.__importQueue ??= {
    pending: [],
    running: new Set(),
    controllers: new Map(),
    retried: new Set(),
    waiting: new Map(),
    transcribeTail: Promise.resolve(),
  });
}

/** The meeting is gone or the job was cancelled: stop quietly, there is nothing to stamp. */
class JobStopped extends Error {}

/** A failure with the words a person reads. */
class ImportFailure extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "ImportFailure";
  }
}

function publishMeeting(m: Meeting): void {
  if (m.orgId) publish(m.orgId, { topic: "meeting", id: m.id });
}

/** Queue a job. Idempotent per meeting; a user's retry earns a fresh automatic-retry budget. */
export function enqueueImport(meetingId: string): void {
  const state = q();
  if (state.running.has(meetingId) || state.pending.includes(meetingId) || state.waiting.has(meetingId)) return;
  state.retried.delete(meetingId);
  state.pending.push(meetingId);
  pump();
}

/** Stop a meeting's job (it was deleted). The caller removes the scratch directory. */
export function cancelImport(meetingId: string): void {
  const state = q();
  state.pending = state.pending.filter((id) => id !== meetingId);
  const timer = state.waiting.get(meetingId);
  if (timer) {
    clearTimeout(timer);
    state.waiting.delete(meetingId);
  }
  state.controllers.get(meetingId)?.abort();
}

function pump(): void {
  const state = q();
  while (state.running.size < MAX_RUNNING && state.pending.length > 0) {
    const id = state.pending.shift()!;
    state.running.add(id);
    void runJob(id)
      .catch((err) => console.error(`[import] job for meeting ${id} threw:`, err instanceof Error ? err.message : err))
      .finally(() => {
        state.running.delete(id);
        pump();
      });
  }
}

/** One at a time through the speech-to-text server. */
function withTranscribeLock<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  const state = q();
  const before = state.transcribeTail;
  let release!: () => void;
  state.transcribeTail = new Promise<void>((resolve) => (release = resolve));
  return (async () => {
    await before;
    try {
      if (signal.aborted) throw new JobStopped();
      return await fn();
    } finally {
      release();
    }
  })();
}

/** Re-read the meeting, patch its import state, write and publish. A meeting that is gone stops the job. */
async function stampImport(
  meetingId: string,
  signal: AbortSignal,
  patch: Partial<MeetingImport>,
  also: Partial<Meeting> | ((fresh: Meeting) => Partial<Meeting>) = {},
): Promise<Meeting> {
  const fresh = await getMeetingById(meetingId);
  if (!fresh || !fresh.import || signal.aborted) throw new JobStopped();
  const next: Meeting = {
    ...fresh,
    ...(typeof also === "function" ? also(fresh) : also),
    import: { ...fresh.import, ...patch, updatedAt: new Date().toISOString() },
  };
  if (patch.state && patch.state !== "failed") delete next.import!.error;
  // A key the patch sets to undefined is cleared, not left to the JSON writer to drop.
  for (const [key, value] of Object.entries(patch)) if (value === undefined) delete next.import![key as keyof MeetingImport];
  await upsertMeeting(next);
  publishMeeting(next);
  return next;
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

async function runJob(meetingId: string): Promise<void> {
  const m = await getMeetingById(meetingId);
  if (!m?.import) return;
  if (m.import.state === "done" || m.import.state === "failed" || m.import.state === "uploading") return;

  const ctrl = new AbortController();
  const state = q();
  state.controllers.set(meetingId, ctrl);
  let keepUpload = false;
  try {
    await processImport(m, ctrl.signal);
  } catch (err) {
    if (err instanceof JobStopped || ctrl.signal.aborted) return;
    const { message, retryable, raw } = describeFailure(err);
    console.error(`[import] meeting ${meetingId} failed: ${raw}`);
    const fresh = await getMeetingById(meetingId);
    if (!fresh?.import) return;
    if (retryable && !state.retried.has(meetingId)) {
      state.retried.add(meetingId);
      await stampImport(meetingId, ctrl.signal, { state: "queued", attempts: (fresh.import.attempts ?? 0) + 1 }).catch(() => {});
      const delay = retryDelayMs(RETRY, 1);
      console.warn(`[import] meeting ${meetingId}: one retry in ${Math.round(delay / 1000)}s`);
      if (delay <= 0) state.pending.push(meetingId);
      else {
        const timer = setTimeout(() => {
          state.waiting.delete(meetingId);
          state.pending.push(meetingId);
          pump();
        }, delay);
        timer.unref?.();
        state.waiting.set(meetingId, timer);
      }
      return;
    }
    keepUpload = fresh.import.kind === "upload" || fresh.import.kind === "recording";
    const failed: Meeting = { ...fresh, import: { ...fresh.import, state: "failed", error: message, updatedAt: new Date().toISOString() } };
    await upsertMeeting(failed);
    publishMeeting(failed);
  } finally {
    state.controllers.delete(meetingId);
    if (state.waiting.has(meetingId) || state.pending.includes(meetingId)) {
      // Waiting for its retry: the file stays for the next run.
    } else if (keepUpload) {
      await pruneToUpload(meetingId);
    } else {
      await removeMeetingDir(meetingId).catch(() => {});
    }
  }
}

/** A failed upload keeps the file it was sent (or its converted audio) a day, so Retry needs no second upload. */
async function pruneToUpload(meetingId: string): Promise<void> {
  const dir = meetingDir(meetingId);
  try {
    for (const name of await readdir(dir)) {
      if (name !== "upload.bin" && name !== "audio.flac") await rm(join(dir, name), { recursive: true, force: true });
    }
  } catch {
    // nothing to prune
  }
}

function describeFailure(err: unknown): { message: string; retryable: boolean; raw: string } {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  if (err instanceof ImportFailure) return { message: err.message, retryable: err.retryable, raw };
  if (err instanceof MediaError || err instanceof ScratchSpaceError) return { message: err.message, retryable: false, raw };
  if (err instanceof ImportFetchError || err instanceof ImportTranscribeError) {
    return { message: err.message, retryable: err.retryable, raw };
  }
  if (err instanceof ProviderApiError || err instanceof DriveNotConnectedError || err instanceof DriveFileError) {
    return { ...driveFailure(err), raw };
  }
  return { message: GENERIC_FAILURE, retryable: false, raw };
}

/** Get the recording onto disk. Returns the source file's path. */
async function acquire(m: Meeting, dir: string, signal: AbortSignal): Promise<string> {
  const imp = m.import!;
  if (imp.kind === "upload" || imp.kind === "recording") {
    const path = uploadFilePath(m.id);
    if (!(await exists(path))) throw new ImportFailure(UPLOAD_INTERRUPTED);
    return path;
  }
  if (imp.kind === "drive") {
    const fileId = imp.sourceKey?.startsWith("drive:") ? imp.sourceKey.slice("drive:".length) : "";
    if (!fileId || !m.createdBy) throw new ImportFailure("This Drive file cannot be read.");
    const token = await driveAccessToken(m.createdBy);
    const res = await driveDownload(token, fileId, { signal });
    const dest = join(dir, "source.bin");
    await saveStream(res.body, dest, { maxBytes: IMPORT_MAX_BYTES, signal });
    return dest;
  }
  const url = classifyImportUrl(imp.sourceUrl ?? "");
  if (url.type === "invalid") throw new ImportFailure(url.error);
  if (url.type === "direct") return (await downloadDirect(url.url, dir, { maxBytes: IMPORT_MAX_BYTES, signal })).path;
  if (url.type === "youtube" || url.type === "hosted") {
    return (await downloadHosted(url.url, dir, { maxBytes: IMPORT_MAX_BYTES, signal })).path;
  }
  throw new ImportFailure("This link is not one video or recording.");
}

async function processImport(m: Meeting, signal: AbortSignal): Promise<void> {
  const id = m.id;
  const imp = m.import!;
  const dir = await ensureMeetingDir(id);
  const audio = join(dir, "audio.flac");

  let durationSec: number;
  if (await exists(audio)) {
    // A retry after conversion: the audio is already here.
    const probe = await probeMedia(audio, { signal });
    durationSec = probe.durationSec;
  } else {
    if (imp.kind === "drive" || imp.kind === "link") await stampImport(id, signal, { state: "fetching" });
    const source = await acquire(m, dir, signal);
    await stampImport(id, signal, { state: "converting" });
    const probe = await probeMedia(source, { signal });
    if (!probe.hasAudio) throw new ImportFailure(NO_AUDIO);
    if (probe.durationSec > IMPORT_MAX_DURATION_SEC) throw new ImportFailure(TOO_LONG);
    durationSec = probe.durationSec;
    const part = join(dir, "audio.part.flac");
    await convertForTranscription(source, part, { signal });
    await rename(part, audio);
    // The original is the big file: it goes the moment the audio exists.
    await rm(source, { force: true });
  }
  if (durationSec > IMPORT_MAX_DURATION_SEC) throw new ImportFailure(TOO_LONG);

  const transcript = await withTranscribeLock(signal, async () => {
    await stampImport(id, signal, { state: "transcribing" });
    return transcribeImportAudio(audio, { signal });
  });

  const segments = attributeFullTranscript([], transcript.segments, 0);
  if (segments.length === 0) throw new ImportFailure(NO_SPEECH);
  if (signal.aborted) throw new JobStopped();
  const kept = await swapTranscriptSegments(id, segments);
  if (kept === 0 && !(await getMeetingById(id))) return;

  // The import stays "transcribing" until the transcript is final: a restart before "done" runs the job again
  // from the converted audio, so a crash between the steps can never leave a meeting without its corrections,
  // its name or its notes.
  await runCorrections(id);
  const named = await generatedName(id, segments);

  // `durationSec` is what MeetingView and the lists read as the meeting's length. `callSec` is how long the
  // notetaker sat in a call, which feeds bot usage, so an import never sets it.
  await stampImport(id, signal, { state: "done", autoTitleFrom: undefined }, (fresh) => ({
    durationSec: Math.max(1, Math.round(durationSec)),
    // Only over the made-up title it was given, never over a name a person typed meanwhile.
    ...(named.title && fresh.import?.autoTitleFrom && fresh.title === fresh.import.autoTitleFrom ? { title: named.title } : {}),
    ...(named.tldr && !fresh.summary ? { summary: { tldr: named.tldr, decisions: [], actionItems: [], topics: [] } } : {}),
  }));
  await settleNotes(id);
}

/** The local-LLM correction pass, gated as the re-transcribe pass's is. It never fails the import. */
async function runCorrections(id: string): Promise<void> {
  if (!correctionLlmConfig()) return;
  try {
    const out = await runCorrectionPass(id);
    if (out.ran) console.log(`[import] correction pass for meeting ${id}: ${out.accepted ?? 0} accepted across ${out.windows} window(s)`);
    else console.log(`[import] correction pass skipped for meeting ${id} (${out.reason ?? "off"})`);
  } catch (err) {
    console.error(`[import] correction pass failed for meeting ${id}:`, err instanceof Error ? err.message : err);
  }
}

/**
 * A made-up title ("Voice recording, ...", "VID_2023...") named from the transcript, with a one-line recap to
 * seed the summary: what a bot meeting's "Google Meet meeting" gets when its call ends (autoTitleByBotId). The
 * same generator, so it falls back to a heuristic when AI is off. Nothing for a title a person gave.
 */
async function generatedName(id: string, segments: TranscriptSegment[]): Promise<{ title?: string; tldr?: string }> {
  const m = await getMeetingById(id);
  const from = m?.import?.autoTitleFrom;
  if (!m || !from || m.title !== from) return {};
  try {
    const { title, tldr } = await withAiPrincipal(m.orgId, () => generateTitleAndRecap(m.title, segments, m.invitedAttendees), m.createdBy);
    return { ...(title && title !== from ? { title } : {}), ...(tldr ? { tldr } : {}) };
  } catch (err) {
    console.error(`[import] could not name meeting ${id}:`, err instanceof Error ? err.message : err);
    return {};
  }
}

/**
 * The notes, and the meeting's end told to the suite either way: by the notes when they run, here when they
 * cannot (too little said) or when queuing them fails, so the CRM and Library always hear of the meeting.
 */
async function settleNotes(id: string): Promise<void> {
  let queued: Meeting | null = null;
  try {
    queued = await enqueueEnhance(id);
  } catch (err) {
    console.error(`[import] could not queue the notes for meeting ${id}:`, err instanceof Error ? err.message : err);
  }
  if (queued) return;
  try {
    await announceMeetingEnded(id);
  } catch (err) {
    console.error(`[import] could not announce meeting ${id}:`, err instanceof Error ? err.message : err);
  }
}

/**
 * Boot recovery. Re-enqueue what a restart left queued or running; an upload
 * whose file is gone, or that nobody finished in a day, fails with words a
 * person can act on.
 */
export async function recoverPendingImports(): Promise<void> {
  try {
    const ids = await listPendingImportIds();
    if (ids.length > 0) console.log(`[import] recovering ${ids.length} interrupted import(s)`);
    for (const id of ids) enqueueImport(id);
    for (const up of await listUploadingImports()) {
      const stale = Date.now() - Date.parse(up.updatedAt || "0") > UPLOAD_ABANDONED_MS;
      if (!stale && (await exists(uploadFilePath(up.id)))) continue;
      const m = await getMeetingById(up.id);
      if (!m?.import || m.import.state !== "uploading") continue;
      const failed: Meeting = {
        ...m,
        import: { ...m.import, state: "failed", error: UPLOAD_INTERRUPTED, updatedAt: new Date().toISOString() },
      };
      await upsertMeeting(failed);
      publishMeeting(failed);
    }
  } catch (err) {
    console.error("[import] recovery scan failed:", err instanceof Error ? err.message : err);
  }
}
