import "server-only";
import { isVisibility, VISIBILITY_ORDER } from "@codefox/shared/access";
import {
  createImports,
  IMPORT_BASE64_MAX_BYTES,
  importFromBase64,
  listImports,
  retryImport,
} from "./import/handlers";
import { IMPORT_CHUNK_BYTES, IMPORT_MAX_BYTES, type CreateImportsResponse, type ImportSummary } from "./import/contract";
import { mintUploadToken, uploadTokenSecretFromEnv } from "./import/upload-token";
import { appBase } from "./deployment";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, jsonResult, routeRequest, sessionOf, type Handler } from "./mcp-kit";

/**
 * Each tool runs the route's own code as the caller. `upload_recording` takes a small file inside the call; a
 * larger one gets an address (`/api/meetings/import/upload/<token>`) to send the bytes to in chunks.
 */

const BASE64_MB = Math.round(IMPORT_BASE64_MAX_BYTES / 1024 / 1024);
const CHUNK_MB = Math.round(IMPORT_CHUNK_BYTES / 1024 / 1024);
const MAX_GB = Math.round(IMPORT_MAX_BYTES / 1024 / 1024 / 1024);

const IMPORT_PATH = "/api/meetings/import";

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
  if (args.visibility !== undefined && !isVisibility(args.visibility)) {
    return errorResult(`visibility must be one of: ${VISIBILITY_ORDER.join(", ")}. Nothing was imported.`);
  }
  for (const key of ["title", "started_at", "mime_type", "last_modified"] as const) {
    if (args[key] !== undefined && typeof args[key] !== "string") return errorResult(`${key} must be a string. Nothing was imported.`);
  }
  if (args.file !== undefined) {
    if (typeof args.file !== "string" || !args.file) {
      return errorResult("file must be the recording's contents as base64 (or a foxden-file: handle). Nothing was imported.");
    }
    const sent = await importFromBase64(sessionOf(ctx), {
      fileBase64: args.file,
      fileName,
      ...(typeof args.mime_type === "string" && args.mime_type ? { mimeType: args.mime_type } : {}),
      ...(typeof args.title === "string" ? { title: args.title } : {}),
      ...(typeof args.started_at === "string" ? { startedAt: args.started_at } : {}),
      ...(args.visibility !== undefined ? { visibility: args.visibility as (typeof VISIBILITY_ORDER)[number] } : {}),
      // The route refuses a malformed list with its own sentence.
      ...(args.attendees !== undefined ? { attendees: args.attendees as string[] } : {}),
      ...(args.language !== undefined ? { language: args.language as "ar" } : {}),
    });
    if (!sent.ok) return fromRoute(sent);
    return jsonResult({
      ...((await sent.json()) as CreateImportsResponse),
      message:
        "The import runs in the background: follow it with list_recording_imports or get_meeting. A recording imported " +
        "before comes back under existing, untouched.",
    });
  }
  const size = args.size_bytes;
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
    return errorResult("size_bytes is required without file: the file's exact size in bytes (wc -c < file), a whole number above 0. Nothing was imported.");
  }
  const secret = uploadTokenSecretFromEnv();
  const base = appBase();
  if (!secret || !base) {
    return errorResult(
      "This server cannot hand out upload addresses: its public address (APP_URL) or session secret (AUTH_SECRET) is not set. " +
        `Send file for one up to ${BASE64_MB} MB, or the web app's Import dialog. Nothing was imported.`,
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
        ...(args.language !== undefined ? { language: args.language } : {}),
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

const retryRecordingImportTool: Handler = async (ctx, args) => {
  const id = typeof args.meeting_id === "string" ? args.meeting_id.trim() : "";
  if (!id) return errorResult("meeting_id is required: the id of a failed import from list_recording_imports.");
  return fromRoute(await retryImport(sessionOf(ctx), id));
};

export const importsToolset: McpToolset = [
  {
    def: {
      name: "upload_recording",
      title: "Import a recording",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        `Import an audio or video file from the person's computer (up to ${MAX_GB} GB: a voice memo, a Zoom or Teams ` +
        "recording, mp4, m4a, mp3, wav...) as a past meeting they own, like the web app's Import. A file you already hold, " +
        `up to ${BASE64_MB} MB, goes in file. For one on the person's computer give its name and exact size: the answer is an upload address and a ready shell command that sends the file in ` +
        `${CHUNK_MB} MB chunks with curl. After the last byte it is transcribed, titled and written up like a recorded ` +
        "call. Calling it again for the same file resumes an unfinished upload.",
      inputSchema: {
        type: "object",
        properties: {
          file_name: { type: "string", description: "The file's name with its extension, like standup.m4a or Client call.mp4" },
          size_bytes: { type: "integer", minimum: 1, description: "The file's exact size in bytes, like the output of wc -c < file. Required without file" },
          file: {
            type: "string",
            description: `The recording's contents as base64 (at most ${BASE64_MB} MB of file), or a foxden-file:<id> handle. Leave it out for a bigger file`,
          },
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
            description: "Who can see it: org, admins (managers only) or private (only you and the people in shared_with; people invited to the call are not let in) (default: the organization's default)",
          },
          attendees: {
            type: "array",
            items: { type: "string" },
            description:
              "Email addresses of the people in the recording: they become the meeting's attendees, used to match it in the CRM and to name speakers",
          },
          language: {
            type: "string",
            enum: ["ar"],
            description: "ar when the people in the recording speak Arabic. Leave it out for every other language. Needs Arabic transcripts on (Settings)",
          },
        },
        required: ["file_name"],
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
        "Your imports of the last seven days with their state (uploading, queued, converting, transcribing, done or " +
        "failed) and any error, and this server's upload limits. Run a failed one again with retry_recording_import; " +
        "start a new one with upload_recording.",
      inputSchema: { type: "object", properties: {} },
    },
    handler: listRecordingImportsTool,
  },
  {
    def: {
      name: "retry_recording_import",
      title: "Retry a failed import",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Run a failed recording import again. Only an import in the failed state can be retried, and an uploaded " +
        "file whose bytes are gone must be sent again with upload_recording. Follow it with list_recording_imports " +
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
];
