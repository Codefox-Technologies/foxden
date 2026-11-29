import "server-only";
import { isVisibility, VISIBILITY_ORDER } from "@codefox/shared/access";
import {
  createImports,
  disconnectDrive,
  IMPORT_BASE64_MAX_BYTES,
  importFromBase64,
  listImports,
  resolveImportSources,
  retryImport,
} from "./import/handlers";
import { IMPORT_CHUNK_BYTES, IMPORT_MAX_BYTES, type CreateImportsResponse, type ImportSummary } from "./import/contract";
import { mintUploadToken, uploadTokenSecretFromEnv } from "./import/upload-token";
import { appBase } from "./deployment";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, jsonResult, routeRequest, sessionOf, type Handler } from "./mcp-kit";

/**
 * The Import recordings dialog over MCP: what the server can import from, a
 * preview of what links stand for, the import itself (links or one file as
 * base64), an upload from a computer, retry, and disconnecting Google Drive.
 * Each tool runs the route's own code (lib/import/handlers.ts) as the caller.
 *
 * A file reaches Arctic two ways from an agent. Small ones ride inside the call
 * (`import_recordings`' `file`, base64 or a `foxden-file:` handle), up to what
 * crosses the edge in one request. Anything up to the screen's own limit goes
 * through `upload_recording`: the same upload import the dialog starts, and an
 * address (`/api/meetings/import/upload/<token>`) the agent sends the bytes to
 * in the browser's chunks, from a shell on the person's computer.
 */

const BASE64_MB = Math.round(IMPORT_BASE64_MAX_BYTES / 1024 / 1024);
const CHUNK_MB = Math.round(IMPORT_CHUNK_BYTES / 1024 / 1024);
const MAX_GB = Math.round(IMPORT_MAX_BYTES / 1024 / 1024 / 1024);

const IMPORT_PATH = "/api/meetings/import";

const urlsOf = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length > 0 && v.every((u) => typeof u === "string" && u.trim()) ? (v as string[]).map((u) => u.trim()) : null;

const importRecordingsTool: Handler = async (ctx, args) => {
  const hasUrls = args.urls !== undefined;
  const hasFile = args.file !== undefined;
  if (hasUrls === hasFile) {
    return errorResult("Send exactly one of urls (links to import) or file (one recording's contents as base64). Nothing was imported.");
  }
  for (const key of ["title", "started_at", "mime_type", "file_name"] as const) {
    if (args[key] !== undefined && typeof args[key] !== "string") return errorResult(`${key} must be a string. Nothing was imported.`);
  }
  if (args.visibility !== undefined && !isVisibility(args.visibility)) {
    return errorResult(`visibility must be one of: ${VISIBILITY_ORDER.join(", ")}. Nothing was imported.`);
  }
  const visibility = args.visibility as (typeof VISIBILITY_ORDER)[number] | undefined;

  let res: Response;
  if (hasUrls) {
    const urls = urlsOf(args.urls);
    if (!urls) return errorResult("urls must be a non-empty list of links (strings). Nothing was imported.");
    res = await createImports(
      sessionOf(ctx),
      routeRequest("POST", IMPORT_PATH, {
        body: {
          items: urls.map((url) => ({ kind: "url", url })),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.started_at !== undefined ? { startedAt: args.started_at } : {}),
          ...(visibility ? { visibility } : {}),
          ...(args.attendees !== undefined ? { attendees: args.attendees } : {}),
        },
      }),
    );
  } else {
    if (typeof args.file !== "string" || !args.file) {
      return errorResult("file must be the recording's contents as base64 (or a foxden-file: handle). Nothing was imported.");
    }
    const fileName = typeof args.file_name === "string" ? args.file_name.trim() : "";
    if (!fileName) return errorResult("file_name is required with file: the recording's name with its extension, like standup.m4a. Nothing was imported.");
    res = await importFromBase64(sessionOf(ctx), {
      fileBase64: args.file,
      fileName,
      ...(typeof args.mime_type === "string" && args.mime_type ? { mimeType: args.mime_type } : {}),
      ...(typeof args.title === "string" ? { title: args.title } : {}),
      ...(typeof args.started_at === "string" ? { startedAt: args.started_at } : {}),
      ...(visibility ? { visibility } : {}),
      // The route refuses a malformed list with its own sentence.
      ...(args.attendees !== undefined ? { attendees: args.attendees as string[] } : {}),
    });
  }
  if (!res.ok) return fromRoute(res);

  const body = (await res.json()) as CreateImportsResponse;
  const driveMissing = body.rejected.some((r) => /google drive/i.test(r.error));
  const notes = [
    "Each import runs in the background. Follow one with list_recording_imports or get_meeting (state: queued, fetching, converting, transcribing, done or failed), and run a failed one again with retry_recording_import.",
    "A recording imported before comes back under existing, untouched.",
  ];
  if (driveMissing) {
    notes.push("Google Drive links need the person to connect Google Drive in the web app first (Import, Google Drive, Connect); then call import_recordings again.");
  }
  return jsonResult({ ...body, message: notes.join(" ") });
};

const UPLOAD_ROUTE = "/api/meetings/import/upload";

/** A loop any Mac or Linux shell runs as it is: chunks in order, resuming from what the server says it holds. */
function uploadCommand(fileName: string, uploadUrl: string, from: number): string {
  const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  return [
    `f=${q(fileName)}; url=${q(uploadUrl)}; size=$(wc -c < "$f" | tr -d ' '); off=${from}`,
    `while [ "$off" -lt "$size" ]; do`,
    `  r=$(tail -c +$((off + 1)) "$f" | head -c ${IMPORT_CHUNK_BYTES} | curl -sS -X PUT -H 'Content-Type: application/octet-stream' --data-binary @- "$url?offset=$off")`,
    `  n=$(printf '%s' "$r" | sed -nE 's/.*"receivedBytes":([0-9]+).*/\\1/p')`,
    `  [ -n "$n" ] || { echo "$r"; break; }`,
    `  off=$n`,
    `done`,
  ].join("\n");
}

const uploadRecordingTool: Handler = async (ctx, args) => {
  const fileName = typeof args.file_name === "string" ? args.file_name.trim() : "";
  if (!fileName) return errorResult("file_name is required: the recording's file name with its extension, like standup.m4a. Nothing was imported.");
  const size = args.size_bytes;
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
    return errorResult("size_bytes is required: the file's exact size in bytes (wc -c < file), a whole number above 0. Nothing was imported.");
  }
  for (const key of ["title", "started_at", "mime_type", "last_modified"] as const) {
    if (args[key] !== undefined && typeof args[key] !== "string") return errorResult(`${key} must be a string. Nothing was imported.`);
  }
  if (args.visibility !== undefined && !isVisibility(args.visibility)) {
    return errorResult(`visibility must be one of: ${VISIBILITY_ORDER.join(", ")}. Nothing was imported.`);
  }
  const secret = uploadTokenSecretFromEnv();
  const base = appBase();
  if (!secret || !base) {
    return errorResult(
      "This server cannot hand out upload addresses: its public address (APP_URL) or session secret (AUTH_SECRET) is not set. " +
        `Use import_recordings with file for a file up to ${BASE64_MB} MB, or the web app's Import dialog. Nothing was imported.`,
    );
  }
  const session = sessionOf(ctx);
  const res = await createImports(
    session,
    routeRequest("POST", IMPORT_PATH, {
      body: {
        items: [
          {
            kind: "upload",
            name: fileName,
            sizeBytes: size,
            ...(typeof args.mime_type === "string" && args.mime_type ? { mimeType: args.mime_type } : {}),
            ...(typeof args.last_modified === "string" && args.last_modified ? { lastModified: args.last_modified } : {}),
          },
        ],
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.started_at !== undefined ? { startedAt: args.started_at } : {}),
        ...(args.visibility !== undefined ? { visibility: args.visibility } : {}),
        // The route refuses a malformed list with its own sentence.
        ...(args.attendees !== undefined ? { attendees: args.attendees } : {}),
      },
    }),
  );
  if (!res.ok) return fromRoute(res);
  const body = (await res.json()) as CreateImportsResponse;
  if (body.rejected.length > 0) {
    return errorResult(`${body.rejected.map((r) => r.error).join(" ")} Nothing was imported.`);
  }
  // A new upload, or one this person started before that still waits for bytes: either takes the file.
  const waiting: ImportSummary | undefined = [...body.created, ...body.existing].find((i) => i.state === "uploading");
  if (!waiting) {
    const before = body.existing[0];
    return jsonResult({
      ...body,
      message: before
        ? `This recording was imported before (meeting ${before.meetingId}, ${before.state}); nothing to upload. A failed one runs again with retry_recording_import.`
        : "Nothing waits for a file.",
    });
  }
  const { token, expiresAt } = mintUploadToken({ meetingId: waiting.meetingId, userId: session.userId, orgId: session.orgId }, secret);
  const uploadUrl = `${base}${UPLOAD_ROUTE}/${token}`;
  const from = waiting.receivedBytes ?? 0;
  return jsonResult({
    meeting_id: waiting.meetingId,
    upload_url: uploadUrl,
    size_bytes: size,
    received_bytes: from,
    chunk_bytes: IMPORT_CHUNK_BYTES,
    expires_at: expiresAt,
    command: uploadCommand(fileName, uploadUrl, from),
    message:
      `Send the file to upload_url in order, at most ${CHUNK_MB} MB per request: PUT upload_url?offset=<bytes sent so far> with the raw bytes ` +
      "as the body. Each answer is {receivedBytes, state}: send the next chunk from receivedBytes. A 409 also answers receivedBytes " +
      "(the server's copy): carry on from there. From a Mac or Linux shell, run command where the file is. The import starts by itself " +
      "after the last byte; follow it with list_recording_imports or get_meeting. The address takes only this file, works until " +
      "expires_at, and stops once the upload is complete. Calling upload_recording again for the same file resumes it.",
  });
};

const listRecordingImportsTool: Handler = async (ctx) => fromRoute(await listImports(sessionOf(ctx)));

const previewRecordingImportTool: Handler = async (ctx, args) => {
  const urls = urlsOf(args.urls);
  if (!urls) return errorResult("urls is required: a non-empty list of links to preview. Nothing was imported.");
  return fromRoute(await resolveImportSources(sessionOf(ctx), routeRequest("POST", `${IMPORT_PATH}/resolve`, { body: { urls } })));
};

const retryRecordingImportTool: Handler = async (ctx, args) => {
  const id = typeof args.meeting_id === "string" ? args.meeting_id.trim() : "";
  if (!id) return errorResult("meeting_id is required: the id of a failed import from list_recording_imports.");
  return fromRoute(await retryImport(sessionOf(ctx), id));
};

const disconnectGoogleDriveTool: Handler = async (ctx, args) => {
  if (args.provider !== "google") return errorResult('provider must be "google" (the only account Drive imports read). Nothing was changed.');
  const res = await disconnectDrive(sessionOf(ctx));
  if (!res.ok) return fromRoute(res);
  return jsonResult({
    ok: true,
    message: "Google Drive is disconnected. Importing from Drive again needs the person to press Connect in the web app's Import dialog.",
  });
};

export const importsToolset: McpToolset = [
  {
    def: {
      name: "import_recordings",
      title: "Import existing recordings",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Import existing recordings as past meetings you own: the web app's Import recordings. Send exactly one of " +
        "urls (links) or file (one recording's contents). A folder or playlist link becomes one meeting per recording. " +
        "Returns created, existing (imported before, untouched) and rejected lists. Each import runs in the " +
        "background: follow it with list_recording_imports or get_meeting, and retry a failed one with " +
        "retry_recording_import. Google Drive links need the person to connect Google Drive in the web app first. " +
        "To see what links stand for before importing, use preview_recording_import.",
      inputSchema: {
        type: "object",
        properties: {
          urls: {
            type: "array",
            items: { type: "string" },
            description:
              "Links to import: Google Drive file or folder links, YouTube video or playlist links, Vimeo or Loom links, " +
              "or direct https links to audio or video files. A folder or playlist becomes one meeting per recording",
          },
          file: {
            type: "string",
            description:
              `One recording's contents as base64 (at most ${BASE64_MB} MB of file). A foxden-file:<id> handle works too: ` +
              "the gateway turns it into base64. Send with file_name, and not together with urls. For a bigger file, " +
              "or one on the person's computer, use upload_recording",
          },
          file_name: { type: "string", description: "The recording's file name with its extension, like standup.m4a. Required with file" },
          mime_type: { type: "string", description: "The file's type, like audio/mp4. Optional, with file" },
          title: { type: "string", description: "Meeting title instead of the file's or video's name. Only when exactly one recording results" },
          started_at: {
            type: "string",
            description: "When the meeting took place, ISO 8601 (like 2026-11-20T14:00:00Z), instead of the recording's own date. Only when exactly one recording results",
          },
          visibility: {
            type: "string",
            enum: [...VISIBILITY_ORDER],
            description: "Who can see it: org, admins (managers only) or private (default: the organization's default)",
          },
          attendees: {
            type: "array",
            items: { type: "string" },
            description:
              "Email addresses of the people in the recordings: they become the meetings' attendees, used to match the meeting in the CRM and to name speakers",
          },
        },
      },
    },
    handler: importRecordingsTool,
  },
  {
    def: {
      name: "upload_recording",
      title: "Upload a recording from a computer",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        `Import an audio or video file from the person's computer (up to ${MAX_GB} GB: a voice memo, a Zoom or Teams ` +
        "recording, mp4, m4a, mp3, wav...) as a past meeting they own, like the web app's Import upload. Give the file's " +
        "name and exact size; the answer is an upload address and a ready shell command that sends the file in " +
        `${CHUNK_MB} MB chunks with curl. After the last byte it is transcribed, titled and written up like a recorded ` +
        "call. Calling it again for the same file resumes an unfinished upload. A file in your Foxden files up to " +
        `${BASE64_MB} MB can go through import_recordings' file instead.`,
      inputSchema: {
        type: "object",
        properties: {
          file_name: { type: "string", description: "The file's name with its extension, like standup.m4a or Client call.mp4" },
          size_bytes: { type: "integer", minimum: 1, description: "The file's exact size in bytes, like the output of wc -c < file" },
          mime_type: { type: "string", description: "The file's type, like audio/mp4 or video/mp4. Optional" },
          last_modified: {
            type: "string",
            description: "The file's own modified time, ISO 8601: the meeting's date when started_at is not given. Optional",
          },
          title: { type: "string", description: "Meeting title instead of the file's name. Optional" },
          started_at: {
            type: "string",
            description: "When the meeting took place, ISO 8601 (like 2026-11-20T14:00:00Z), instead of the file's own date. Optional",
          },
          visibility: {
            type: "string",
            enum: [...VISIBILITY_ORDER],
            description: "Who can see it: org, admins (managers only) or private (default: the organization's default)",
          },
          attendees: {
            type: "array",
            items: { type: "string" },
            description:
              "Email addresses of the people in the recording: they become the meeting's attendees, used to match it in the CRM and to name speakers",
          },
        },
        required: ["file_name", "size_bytes"],
      },
    },
    handler: uploadRecordingTool,
  },
  {
    def: {
      name: "list_recording_imports",
      title: "List recording imports",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "What this server can import from (upload limits, whether Google Drive is connected, whether YouTube, Vimeo " +
        "and Loom links work) and your imports of the last seven days with their state (queued, fetching, converting, " +
        "transcribing, done or failed) and any error. Run a failed one again with retry_recording_import; start new " +
        "ones with import_recordings.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: listRecordingImportsTool,
  },
  {
    def: {
      name: "preview_recording_import",
      title: "Preview a recording import",
      annotations: { readOnlyHint: true, openWorldHint: true },
      description:
        "Show which recordings some links stand for (a Drive folder or a playlist expanded into its files) and which " +
        "you imported already, without importing anything. Google Drive links need Google Drive connected in the web " +
        "app. Import what you see with import_recordings.",
      inputSchema: {
        type: "object",
        properties: {
          urls: {
            type: "array",
            items: { type: "string" },
            description:
              "Links to look up: Google Drive file or folder links, YouTube video or playlist links, Vimeo or Loom links, or direct https links to audio or video files",
          },
        },
        required: ["urls"],
      },
    },
    handler: previewRecordingImportTool,
  },
  {
    def: {
      name: "retry_recording_import",
      title: "Retry a failed import",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Run a failed recording import again. Only an import in the failed state can be retried, and an uploaded " +
        "file whose bytes are gone must be sent again with import_recordings. Follow it with list_recording_imports " +
        "or get_meeting.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: { type: "string", description: "The id of the failed import's meeting, from list_recording_imports" },
        },
        required: ["meeting_id"],
      },
    },
    handler: retryRecordingImportTool,
  },
  {
    def: {
      name: "disconnect_google_drive",
      title: "Disconnect Google Drive",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      confirm: { arg: "provider" },
      description:
        "Stop reading your Google Drive: forgets the connection used to import recordings from Drive. Meetings already " +
        "imported stay. Importing from Drive again needs the person to press Connect in the web app's Import dialog; " +
        "list_recording_imports shows whether Drive is connected. Pass provider google, and the same value as confirm.",
      inputSchema: {
        type: "object",
        properties: {
          provider: { type: "string", enum: ["google"], description: "The account to stop reading: google" },
        },
        required: ["provider"],
      },
    },
    handler: disconnectGoogleDriveTool,
  },
];
