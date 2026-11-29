/**
 * The recording import's wire contract: what the browser, the routes and the
 * MCP tools say to each other. Shared by both sides, so it imports nothing
 * server-only.
 *
 * The flow:
 *   1. GET  /api/meetings/import              sources (what this box can import from) + recent imports
 *   2. POST /api/meetings/import/resolve      links → the recordings behind them (a Drive folder,
 *                                              a playlist), each marked when it was imported already
 *   3. POST /api/meetings/import              create one meeting per item; an upload comes back `uploading`
 *   4. PUT  /api/meetings/import/<id>/upload?offset=N   upload chunks, in order; the last one queues the job
 *   5. POST /api/meetings/import/<id>/retry   run a failed import again
 *   GET    /api/meetings/import/drive/connect  Google's consent for Drive (a redirect)
 *   DELETE /api/meetings/import/drive          forget the Drive connection
 */
import type { MeetingVisibility, ImportSourceKind, ImportState } from "../types";

/** One upload chunk. Under every edge in front of the app (nginx and Caddy cap a body at 25 MB, Next's proxy buffers 10 MB). */
export const IMPORT_CHUNK_BYTES = 8 * 1024 * 1024;
/** The largest file one import takes. */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024 * 1024;
/** The longest recording one import takes: past it the transcription request outgrows the bot-service's cap. */
export const IMPORT_MAX_DURATION_SEC = 5 * 60 * 60;
/** Items in one create request, and recordings one resolve expands a folder or playlist into. */
export const IMPORT_MAX_ITEMS = 200;
/** Links in one resolve request. */
export const IMPORT_MAX_LINKS = 50;

/** What the file picker offers. ffmpeg reads more than this; these are what people have. */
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

/** One recording to import. */
export type ImportItemInput =
  /** A file the browser will upload (or audio it recorded: `recorded`). */
  | {
      kind: "upload";
      name: string;
      sizeBytes: number;
      mimeType?: string;
      /** ISO. The file's own date, which becomes the meeting's date. */
      lastModified?: string;
      recorded?: boolean;
    }
  /** A Drive file by id (what resolve hands back for each file in a folder). */
  | { kind: "drive"; fileId: string }
  /**
   * A link: a Drive file or folder, a YouTube video or playlist, a Vimeo or
   * Loom video, or a direct link to a media file. A folder or playlist becomes
   * one meeting per recording in it.
   */
  | { kind: "url"; url: string };

export interface CreateImportsRequest {
  items: ImportItemInput[];
  /** Who can see the new meetings. The org's default sharing when absent. */
  visibility?: MeetingVisibility;
  /** One item only: the meeting's title instead of the file's name. */
  title?: string;
  /** One item only: ISO date of the meeting instead of the recording's own. */
  startedAt?: string;
  /**
   * Emails of the people in these recordings, for every meeting this request creates: its attendees, as a
   * calendar invite's are. The CRM and Library match the call to a company by them and the notes name speakers
   * from them. An imported meeting's recap still goes to its owner only.
   */
  attendees?: string[];
}

/** People one import request names. */
export const IMPORT_MAX_ATTENDEES = 50;

/** An import as the dialog and the tools show it. */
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
  /** ISO: the meeting's date (the recording's own, or the one chosen). */
  startedAt: string;
  /** Seconds, once the recording has been read. */
  durationSec?: number;
  requestedAt: string;
  updatedAt: string;
}

export interface CreateImportsResponse {
  /** New meetings. An upload is `uploading` and waits for its chunks. */
  created: ImportSummary[];
  /** Recordings this person imported before: the existing meeting, untouched. */
  existing: ImportSummary[];
  /** Items that could not be imported, with why. `input` is the link or file name. */
  rejected: { input: string; error: string }[];
}

export interface ImportSourcesState {
  upload: { maxBytes: number; chunkBytes: number; maxDurationSec: number };
  drive: {
    /** The box has a Google client. Without one Drive is not offered. */
    configured: boolean;
    /** This person granted Drive access, and it still works. */
    connected: boolean;
    /** The Google account Drive is read as. */
    email?: string;
    /** The grant was revoked or expired: connect again. */
    needsReconnect?: boolean;
    /** Where the browser goes to grant it. */
    connectUrl: string;
  };
  /** YouTube, Vimeo and Loom need the downloader in the image; direct media links work regardless. */
  link: { available: boolean; hostedVideo: boolean };
}

export interface ListImportsResponse {
  sources: ImportSourcesState;
  /** This person's imports of the last seven days, newest first. */
  imports: ImportSummary[];
}

export interface ResolveImportsRequest {
  urls: string[];
}

/** One recording a link stands for. */
export interface ResolvedImportItem {
  /** The source key: the same recording resolves to the same key. */
  key: string;
  kind: "drive" | "link";
  name: string;
  sizeBytes?: number;
  mimeType?: string;
  durationSec?: number;
  /** ISO: the recording's own date, when the source says. */
  createdAt?: string;
  /** Where it lives, for a person to open. */
  sourceUrl: string;
  /** What to send in a create request to import exactly this recording. */
  input: ImportItemInput;
  /** Set when this person imported it already: that meeting. */
  existingMeetingId?: string;
  /** The folder or playlist it was found in, when it came from one. */
  container?: string;
}

export interface ResolveImportsResponse {
  items: ResolvedImportItem[];
  errors: { url: string; error: string }[];
  /** A folder or playlist held more than IMPORT_MAX_ITEMS recordings; the rest were left out. */
  truncated?: boolean;
}

export interface UploadChunkResponse {
  receivedBytes: number;
  state: ImportState;
}

/**
 * A chunk that does not start where the server's copy ends (409). The browser
 * resumes from `receivedBytes`, which is how an interrupted upload continues.
 */
export interface UploadChunkConflict {
  error: string;
  receivedBytes: number;
}
