/**
 * Shared by the browser and the server, so it imports nothing server-only.
 * 1. GET /api/meetings/import: this box's limits and recent imports
 * 2. POST /api/meetings/import: one meeting per file, waiting as `uploading`
 * 3. PUT /api/meetings/import/<id>/upload?offset=N: chunks in order; the last one queues the job
 * 4. POST /api/meetings/import/<id>/retry: run a failed import again
 */
import type { MeetingVisibility, ImportSourceKind, ImportState } from "../types";

/** Under every edge's body limit: nginx and Caddy cap at 25 MB, Next's proxy buffers 10 MB. */
export const IMPORT_CHUNK_BYTES = 8 * 1024 * 1024;
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024 * 1024;
/** Past it the transcription request outgrows the bot-service's cap. */
export const IMPORT_MAX_DURATION_SEC = 5 * 60 * 60;
export const IMPORT_MAX_ITEMS = 200;

/** ffmpeg reads more than this; these are what people have. */
export const IMPORT_ACCEPT = [
  "audio/*",
  "video/*",
  ".mp3",
  ".m4a",
  ".wav",
  ".ogg",
  ".oga",
  ".opus",
  ".flac",
  ".aac",
  ".wma",
  ".amr",
  ".webm",
  ".mp4",
  ".m4v",
  ".mov",
  ".mkv",
  ".avi",
  ".3gp",
  ".mpeg",
  ".mpg",
].join(",");

export interface ImportItemInput {
  kind: "upload";
  name: string;
  sizeBytes: number;
  mimeType?: string;
  /** ISO; becomes the meeting's date. */
  lastModified?: string;
  recorded?: boolean;
}

export interface CreateImportsRequest {
  items: ImportItemInput[];
  /** The org's default sharing when absent. */
  visibility?: MeetingVisibility;
  /** For one item only. */
  title?: string;
  /** For one item only, ISO. */
  startedAt?: string;
  /**
   * Attendees of every meeting this request makes. The CRM and Library match the call by them. The recap still
   * goes to the owner only.
   */
  attendees?: string[];
  /** Refused while the install's setting is off. */
  language?: "ar";
}

export const IMPORT_MAX_ATTENDEES = 50;

export interface ImportSummary {
  meetingId: string;
  title: string;
  kind: ImportSourceKind;
  state: ImportState;
  name: string;
  sourceUrl?: string;
  sizeBytes?: number;
  receivedBytes?: number;
  error?: string;
  /** ISO: the recording's own date, or the one chosen. */
  startedAt: string;
  /** In seconds, once the recording has been read. */
  durationSec?: number;
  requestedAt: string;
  updatedAt: string;
}

export interface CreateImportsResponse {
  /** An upload is `uploading` and waits for its chunks. */
  created: ImportSummary[];
  /** Imported before by this person: the existing meeting, untouched. */
  existing: ImportSummary[];
  /** `input` is the link or file name. */
  rejected: { input: string; error: string }[];
}

export interface ImportSourcesState {
  upload: { maxBytes: number; chunkBytes: number; maxDurationSec: number };
  arabic: boolean;
}

export interface ListImportsResponse {
  sources: ImportSourcesState;
  /** The last seven days, newest first. */
  imports: ImportSummary[];
}

export interface UploadChunkResponse {
  receivedBytes: number;
  state: ImportState;
}

/** The chunk does not start where the server's copy ends (409): the browser resumes from `receivedBytes`. */
export interface UploadChunkConflict {
  error: string;
  receivedBytes: number;
}
