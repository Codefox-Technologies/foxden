/**
 * The browser half of a recording import: sends each chosen file to the server
 * in chunks (lib/import/contract.ts), one file at a time.
 *
 * A module-level store, not component state: closing the import dialog must not
 * stop bytes that are going up, and reopening it shows where they got to. The
 * dialog reads it with `useImportUploads`.
 *
 * A chunk the server did not expect (409) names how much it holds
 * (`receivedBytes`), and the upload continues from there. That is also how an
 * upload that was cut off resumes: the next attempt asks from where it knows,
 * and the server corrects it.
 */
import { useSyncExternalStore } from "react";
import { IMPORT_CHUNK_BYTES, type UploadChunkConflict, type UploadChunkResponse } from "./import/contract";

export type UploadStatus = "queued" | "uploading" | "done" | "failed" | "cancelled";

export interface UploadProgress {
  meetingId: string;
  name: string;
  size: number;
  /** Bytes the server confirmed. */
  sentBytes: number;
  status: UploadStatus;
  error?: string;
}

/** Tries per chunk for a network error or a 5xx, with the waits between them. */
const CHUNK_ATTEMPTS = 3;
const BACKOFF_MS = [1_000, 3_000];
/** A server that keeps correcting the offset by a different amount is not converging; stop rather than loop. */
const MAX_RESUMES = 20;

interface Entry {
  file: File;
  progress: UploadProgress;
  controller: AbortController | null;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let snapshot: readonly UploadProgress[] = [];
let running = false;

function emit(): void {
  snapshot = [...entries.values()].map((e) => e.progress);
  syncUnloadGuard();
  for (const l of listeners) l();
}

function patch(meetingId: string, change: Partial<UploadProgress>): void {
  const e = entries.get(meetingId);
  if (!e) return;
  e.progress = { ...e.progress, ...change };
  emit();
}

export function subscribeUploads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getUploadsSnapshot(): readonly UploadProgress[] {
  return snapshot;
}

const EMPTY: readonly UploadProgress[] = [];

export function useImportUploads(): readonly UploadProgress[] {
  return useSyncExternalStore(subscribeUploads, getUploadsSnapshot, () => EMPTY);
}

/** True while any file still has bytes to send. */
export function uploadsPending(): boolean {
  return snapshot.some((p) => p.status === "queued" || p.status === "uploading");
}

function onBeforeUnload(e: BeforeUnloadEvent): void {
  e.preventDefault();
  // Older browsers want a returnValue; the text itself is never shown.
  e.returnValue = "";
}

let guarded = false;
function syncUnloadGuard(): void {
  if (typeof window === "undefined") return;
  const need = uploadsPending();
  if (need && !guarded) window.addEventListener("beforeunload", onBeforeUnload);
  else if (!need && guarded) window.removeEventListener("beforeunload", onBeforeUnload);
  guarded = need;
}

/** Queue files for upload, each against the meeting `createImports` made for it. */
export function enqueueUploads(items: { meetingId: string; file: File }[]): void {
  for (const { meetingId, file } of items) {
    entries.set(meetingId, {
      file,
      controller: null,
      progress: { meetingId, name: file.name, size: file.size, sentBytes: 0, status: "queued" },
    });
  }
  emit();
  void pump();
}

/** Stop a file that is queued or going up. The bytes already sent stay on the server. */
export function cancelUpload(meetingId: string): void {
  const e = entries.get(meetingId);
  if (!e || (e.progress.status !== "queued" && e.progress.status !== "uploading")) return;
  e.controller?.abort();
  patch(meetingId, { status: "cancelled", error: "Cancelled." });
}

/** Send a failed or cancelled file again, from where the server says it left off. */
export function retryUpload(meetingId: string): void {
  const e = entries.get(meetingId);
  if (!e || (e.progress.status !== "failed" && e.progress.status !== "cancelled")) return;
  patch(meetingId, { status: "queued", error: undefined });
  void pump();
}

/** Forget the files that are over, so a list of them does not grow for the life of the tab. */
export function clearFinishedUploads(): void {
  for (const [id, e] of entries) {
    if (e.progress.status === "done") entries.delete(id);
  }
  emit();
}

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const next = [...entries.values()].find((e) => e.progress.status === "queued");
      if (!next) break;
      await uploadOne(next);
    }
  } finally {
    running = false;
  }
}

class UploadFailure extends Error {}

async function uploadOne(e: Entry): Promise<void> {
  const { meetingId } = e.progress;
  const { file } = e;
  if (file.size === 0) {
    patch(meetingId, { status: "failed", error: "The file is empty." });
    return;
  }
  const controller = new AbortController();
  e.controller = controller;
  patch(meetingId, { status: "uploading", error: undefined });
  try {
    let offset = e.progress.sentBytes;
    let resumes = 0;
    while (offset < file.size) {
      const end = Math.min(offset + IMPORT_CHUNK_BYTES, file.size);
      const result = await sendChunk(meetingId, offset, file.slice(offset, end), controller.signal);
      if (result.kind === "ok") {
        offset = result.receivedBytes ?? end;
      } else {
        // The server holds a different amount than we thought: carry on from its count.
        if (result.receivedBytes === offset || ++resumes > MAX_RESUMES) {
          throw new UploadFailure(result.error);
        }
        offset = Math.min(result.receivedBytes, file.size);
      }
      patch(meetingId, { sentBytes: offset });
    }
    patch(meetingId, { status: "done", sentBytes: file.size });
  } catch (err) {
    if (controller.signal.aborted) return; // cancelUpload already said so
    patch(meetingId, {
      status: "failed",
      error: err instanceof UploadFailure ? err.message : "The upload was interrupted. Check your connection and retry.",
    });
  } finally {
    e.controller = null;
  }
}

type ChunkResult = { kind: "ok"; receivedBytes?: number } | { kind: "conflict"; receivedBytes: number; error: string };

async function sendChunk(meetingId: string, offset: number, body: Blob, signal: AbortSignal): Promise<ChunkResult> {
  let lastError = "The upload was interrupted. Check your connection and retry.";
  for (let attempt = 0; attempt < CHUNK_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(BACKOFF_MS[attempt - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1], signal);
    let res: Response;
    try {
      res = await fetch(`/api/meetings/import/${encodeURIComponent(meetingId)}/upload?offset=${offset}`, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body,
        signal,
      });
    } catch {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      continue; // a network error: try again
    }
    if (res.ok) {
      const j = (await res.json().catch(() => null)) as Partial<UploadChunkResponse> | null;
      return { kind: "ok", receivedBytes: typeof j?.receivedBytes === "number" ? j.receivedBytes : undefined };
    }
    const j = (await res.json().catch(() => null)) as Partial<UploadChunkConflict> | null;
    if (res.status === 409 && typeof j?.receivedBytes === "number") {
      return { kind: "conflict", receivedBytes: j.receivedBytes, error: j.error || "The server's copy does not match." };
    }
    if (res.status >= 500) {
      lastError = j?.error || lastError;
      continue;
    }
    // Any other refusal will not change on a second try.
    throw new UploadFailure(j?.error || res.statusText || "The server refused the upload.");
  }
  throw new UploadFailure(lastError);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
