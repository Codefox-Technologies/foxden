import { clampLimit } from "@codefox/shared/list/params.ts";
import { MCP_INLINE_FILE_MAX_BYTES, fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { toWireResult } from "@codefox/shared/mcp/server.ts";
import {
  cachedFileText,
  documentKey,
  isTextMime,
  parsePages,
  READER_BUSY,
  readerBusy,
  readFileText,
  READ_DEFAULT_CHARS,
  READ_MAX_CHARS,
  safeFileName,
  unreadable,
} from "./file-content";
import { fetchSourceUrl, type SourceFetch } from "./source-url";

/**
 * The `foxden` gateway's files: an agent uploads, writes, reads and downloads files
 * through the gateway, and moves them between products by handle without their bytes going through
 * the model.
 *
 * - **The store** is Admin's (`suite_files`, `modules/suite-files/service.ts`), reached through the
 *   `FileStore` port, scoped to one caller: only the owner reads, lists or deletes a file, and an
 *   agent identity owns its own. Every create, read and delete is in Admin's audit log.
 * - **Handles.** In any forwarded call, a string argument whose whole value is
 *   `foxden-file:<id>` (or its pre-rename spelling, `foxden-file:<id>`) is replaced with that file's
 *   bytes as base64 before the product sees it (`expandHandles`), after an ownership check. A
 *   product's own size limit still applies, and its refusal comes back unchanged.
 * - **Capture.** A product result carrying an embedded resource with a `blob` is kept as a
 *   `captured` file (`captureFiles`), and the result gains a `resource_link` block and
 *   `foxden_file_id` (in its `structuredContent` when the tool declares no `outputSchema`, else in a
 *   text block; the pre-rename `foxden_file_id` spelling travels beside it for now), its own
 *   content otherwise untouched. A read-only connection captures nothing.
 * - **Resources.** `resources/list` and `resources/read` answer the caller's files as
 *   `foxden://files/<id>`.
 *
 * Pure apart from the port: no db, no env, so the gateway's tests run it against a fake store.
 */

/** The most one file may be, however it arrives. Also the `suite_files_size_ck` constraint. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** What one organisation's live files may add up to. */
export const ORG_QUOTA_BYTES = 1024 * 1024 * 1024;
/** How long a file is kept; the suite events router's hourly purge deletes it after. */
export const FILE_TTL_MS = 7 * 24 * 60 * 60_000;
/** How long an upload or download URL lives (`modules/suite-files/token.ts`); each is single-use too. */
export const TRANSFER_TOKEN_TTL_MS = 15 * 60_000;
/**
 * What one request may expand from handles, all its calls together (a batch's 25 included): one
 * file's worth. A handle is a convenience over the model's context, never a way to make the gateway
 * hold a gigabyte for one request.
 */
export const HANDLE_REQUEST_MAX_BYTES = MAX_FILE_BYTES;
/**
 * The most file a tool takes by handle, where its product says so in its own code: a handle
 * past it is refused from the file's size alone, before its bytes are read, audited and sent as base64 only
 * for the product to refuse them. Every other tool gets `HANDLE_REQUEST_MAX_BYTES`, and its own refusal.
 */
export const HANDLE_TOOL_MAX_BYTES: Readonly<Record<string, number>> = {
  // `MAX_DOCUMENT_BYTES` in products/crm/src/modules/client-record/content.ts.
  fennec_add_document: 25 * 1024 * 1024,
  fennec_add_document_version: 25 * 1024 * 1024,
  // `MCP_MAX_PDF_BYTES` in products/corsac/lib/mcp/tools.ts.
  corsac_create_document: 21 * 1024 * 1024,
  corsac_create_template: 21 * 1024 * 1024,
  // A file travels to save_page inline, up to `MCP_INLINE_FILE_MAX_BYTES` (products/library/lib/mcp/tools.ts).
  library_save_page: MCP_INLINE_FILE_MAX_BYTES,
};
/** `content_base64` and `content` travel inline in the request body: at most the inline file size. */
export const INLINE_UPLOAD_MAX_BYTES = MCP_INLINE_FILE_MAX_BYTES;

export const HANDLE_PREFIX = "foxden-file:";
/** The handle prefix before the gateway was renamed: accepted anywhere, never emitted. */
export const LEGACY_HANDLE_PREFIX = "codefox-file:";
export const FILE_URI_PREFIX = "foxden://files/";
/** The resource URI prefix before the rename: accepted on read, never emitted. */
export const LEGACY_FILE_URI_PREFIX = "codefox://files/";
const FILE_ID = /^fil_[a-z0-9]{1,60}$/;
const HANDLE = /^(?:foxden-file|codefox-file):(fil_[a-z0-9]{1,60})$/;

export const LIST_FILES_DEFAULT = 25;
export const LIST_FILES_MAX = 100;

export type FileSource = "upload" | "url" | "written" | "captured";
export type FileReadPurpose = "download" | "read" | "handle" | "resource";

/** A file as the gateway shows it: never its bytes. */
export interface SuiteFileMeta {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  sha256: string | null;
  source: FileSource;
  sourceProduct: string | null;
  sourceTool: string | null;
  createdAt: string;
  expiresAt: string;
}

export type CreateRefusal = { ok: false; code: "too_large" | "quota_exceeded"; usedBytes?: number };
/** A new pending upload's refusals: the store's, or this person already at the most uploads waiting at once. */
export type PendingRefusal = CreateRefusal | { ok: false; code: "too_many_pending"; pending: number };

/** One caller's files; the route wires it to `modules/suite-files/service.ts`. */
export interface FileStore {
  /** Store bytes. The type is sniffed from them by the store; `mimeHint` is believed only for a text subtype. */
  create(input: {
    fileName: string;
    bytes: Uint8Array;
    source: FileSource;
    mimeHint?: string;
    product?: string;
    tool?: string;
  }): Promise<{ ok: true; file: SuiteFileMeta; reused?: boolean } | CreateRefusal>;
  /** A file whose bytes arrive later, by the single-use URL this returns. */
  createPending(input: { fileName: string; mimeHint?: string }): Promise<
    { ok: true; file: SuiteFileMeta; uploadUrl: string; expiresAt: string } | PendingRefusal
  >;
  /** The caller's own live file and its bytes, audited as a read; null for anyone else's, expired or unknown. */
  read(id: string, purpose: FileReadPurpose, context?: { product?: string; tool?: string }): Promise<{ file: SuiteFileMeta; bytes: Uint8Array } | null>;
  /** Without bytes, unaudited: for listing and links. */
  meta(id: string): Promise<SuiteFileMeta | null>;
  /**
   * Audits a read of the caller's own live file without fetching its bytes: a window of a document whose text
   * was kept from an earlier read is still a read (every read is audited). `file` is what `meta` answered in the
   * same call, which was the ownership check, so this records the read and queries nothing else.
   */
  noteRead(file: SuiteFileMeta, purpose: FileReadPurpose): Promise<void>;
  list(input: { limit: number; cursor?: string | null }): Promise<{ files: SuiteFileMeta[]; nextCursor: string | null } | { invalidCursor: true }>;
  remove(id: string): Promise<boolean>;
  /** A single-use download URL for the caller's own live file. */
  downloadUrl(id: string): Promise<{ url: string; expiresAt: string } | null>;
}

const toolError = (text: string) => ({ content: [{ type: "text", text }], isError: true });
const mb = (n: number) => `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`;

export const UPLOAD_FILE_TOOL_NAME = "foxden_upload_file";
export const DOWNLOAD_FILE_TOOL_NAME = "foxden_download_file";
export const READ_FILE_TOOL_NAME = "foxden_read_file";
export const WRITE_FILE_TOOL_NAME = "foxden_write_file";
export const LIST_FILES_TOOL_NAME = "foxden_list_files";
export const DELETE_FILE_TOOL_NAME = "foxden_delete_file";

const FILE_ID_PROP = { type: "string", description: "The file id (fil_…), from foxden_list_files or the tool that made it" } as const;

const LIMITS =
  `Files are kept ${FILE_TTL_MS / (24 * 60 * 60_000)} days, at most ${mb(MAX_FILE_BYTES)} each and ` +
  `${ORG_QUOTA_BYTES / (1024 * 1024 * 1024)} GB per organisation.`;

export const UPLOAD_FILE_TOOL = {
  name: UPLOAD_FILE_TOOL_NAME,
  title: "Upload a file to your Foxden files",
  description:
    "Put a file in your Foxden files and get its id, to hand to any app's tool as \"foxden-file:<id>\" " +
    "(the bytes go to that app without passing through you). Give file_name and exactly one of: " +
    `content_text (text), content_base64 (bytes, up to ${mb(INLINE_UPLOAD_MAX_BYTES)}), or source_url (an https ` +
    "URL Foxden fetches; public addresses only, no redirects). Give none of them to get an upload_url instead: " +
    "if you have a shell, upload a local file with curl -T <path> \"<upload_url>\" rather than sending it as " +
    `base64. The URL works once, for ${TRANSFER_TOKEN_TTL_MS / 60_000} minutes. ${LIMITS} The type is read from the bytes.`,
  inputSchema: {
    type: "object",
    properties: {
      file_name: { type: "string", description: "The file's name, e.g. report.pdf" },
      mime_type: { type: "string", description: "Optional. Used only to tell text formats apart (text/csv, text/markdown); the type is read from the bytes" },
      content_text: { type: "string", description: "The file's content as text" },
      content_base64: { type: "string", description: `The file's bytes as base64, up to ${mb(INLINE_UPLOAD_MAX_BYTES)}` },
      source_url: { type: "string", description: "An https URL to fetch the file from" },
    },
    required: ["file_name"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};

export const DOWNLOAD_FILE_TOOL = {
  name: DOWNLOAD_FILE_TOOL_NAME,
  title: "Download one of your Foxden files",
  description:
    `Get one of your Foxden files by id: its bytes attached to the result when it is up to ${mb(MCP_INLINE_FILE_MAX_BYTES)}, ` +
    `and a download_url that works once, for ${TRANSFER_TOKEN_TTL_MS / 60_000} minutes (with a shell: curl -o <path> ` +
    "\"<download_url>\"). To pass a file to another tool, give that tool \"foxden-file:<id>\" instead of downloading it. " +
    "To read a document's words, use foxden_read_file. Changes nothing.",
  inputSchema: {
    type: "object",
    properties: { file_id: FILE_ID_PROP },
    required: ["file_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: false },
};

export const READ_FILE_TOOL = {
  name: READ_FILE_TOOL_NAME,
  title: "Read one of your Foxden files as text",
  description:
    "Get the text of one of your Foxden files: a PDF, Word, PowerPoint or Excel document's words, or a CSV, JSON, " +
    `Markdown, HTML or text file as it is. Long documents come a window at a time: up to max_chars (default ${READ_DEFAULT_CHARS}, ` +
    `at most ${READ_MAX_CHARS}) from offset, or a PDF's pages ("3", "2-5"); the answer gives the total so you can read on. ` +
    "Changes nothing.",
  inputSchema: {
    type: "object",
    properties: {
      file_id: FILE_ID_PROP,
      pages: { type: "string", description: 'A PDF\'s page or range, "3" or "2-5"' },
      offset: { type: "integer", minimum: 0, description: "Character to start from (default 0)" },
      max_chars: { type: "integer", minimum: 1, maximum: READ_MAX_CHARS, description: `How many characters (default ${READ_DEFAULT_CHARS})` },
    },
    required: ["file_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

export const WRITE_FILE_TOOL = {
  name: WRITE_FILE_TOOL_NAME,
  title: "Write a text file to your Foxden files",
  description:
    "Save text you wrote (Markdown, CSV, JSON, HTML or plain text) as a file in your Foxden files and get its id, to " +
    `hand to any app's tool as "foxden-file:<id>". The name's extension says the format (notes.md, rows.csv). ${LIMITS}`,
  inputSchema: {
    type: "object",
    properties: {
      file_name: { type: "string", description: "The file's name, e.g. summary.md" },
      content: { type: "string", description: "The file's text" },
    },
    required: ["file_name", "content"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

export const LIST_FILES_TOOL = {
  name: LIST_FILES_TOOL_NAME,
  title: "List your Foxden files",
  description:
    "List your Foxden files, newest first: each one's id, name, type, size, where it came from and when it expires " +
    "(files an app returned to you are kept here too). Pass cursor from the last answer for the next page. Changes nothing.",
  inputSchema: {
    type: "object",
    properties: {
      limit: { type: "integer", minimum: 1, maximum: LIST_FILES_MAX, description: `How many (default ${LIST_FILES_DEFAULT})` },
      cursor: { type: "string", description: "nextCursor from the previous answer" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

export const DELETE_FILE_TOOL = {
  name: DELETE_FILE_TOOL_NAME,
  title: "Delete one of your Foxden files",
  description: "Delete one of your Foxden files by id, now rather than when it expires. Permanent.",
  inputSchema: {
    type: "object",
    properties: { file_id: FILE_ID_PROP },
    required: ["file_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
};

export const FILE_TOOLS = [UPLOAD_FILE_TOOL, DOWNLOAD_FILE_TOOL, READ_FILE_TOOL, WRITE_FILE_TOOL, LIST_FILES_TOOL, DELETE_FILE_TOOL];
export const FILE_TOOL_NAMES: ReadonlySet<string> = new Set(FILE_TOOLS.map((t) => t.name));
/** The file tools that store or delete, which a read-only connection does not list. */
export const FILE_WRITERS: ReadonlySet<string> = new Set([UPLOAD_FILE_TOOL_NAME, WRITE_FILE_TOOL_NAME, DELETE_FILE_TOOL_NAME]);

/**
 * Why a file tool (with these arguments) cannot run on a schedule, or null when it may. A scheduled
 * run keeps a 500-character summary, never a result, so an upload URL (nobody is there to use it in
 * fifteen minutes), a download or a read has nowhere to go; storing, writing and deleting do.
 *
 * Storing and writing run once, never on a repeat (product owner): each run would keep a
 * fresh copy, and the quota is the whole organisation's (`ORG_QUOTA_BYTES`), so one person's repeating
 * job would fill it and stop everyone's uploads and captures. `repeats` is whether the schedule does.
 */
export function fileScheduleRefusal(tool: string, args: unknown, repeats = false): string | null {
  const a = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  if (repeats && (tool === UPLOAD_FILE_TOOL_NAME || tool === WRITE_FILE_TOOL_NAME)) {
    return (
      `${tool} cannot repeat on a schedule: each run would store another copy in your organisation's shared ` +
      `${ORG_QUOTA_BYTES / (1024 * 1024 * 1024)} GB of Foxden files, until nobody in it could store a file. ` +
      "Schedule it once with runAt, or call it when you need it."
    );
  }
  if (tool === WRITE_FILE_TOOL_NAME || tool === DELETE_FILE_TOOL_NAME) return null;
  if (tool === UPLOAD_FILE_TOOL_NAME) {
    return a.content_text === undefined && a.content_base64 === undefined && a.source_url === undefined
      ? "foxden_upload_file without content or source_url hands out an upload URL, which a schedule has no one to use; schedule it with source_url."
      : null;
  }
  return `${tool} answers with a file or its text, which a scheduled run does not keep; call it when you need it.`;
}

/** A file as a tool answer shows it: what an agent passes on, and when it goes. */
export function fileView(file: SuiteFileMeta): Record<string, unknown> {
  return {
    file_id: file.id,
    handle: `${HANDLE_PREFIX}${file.id}`,
    uri: `${FILE_URI_PREFIX}${file.id}`,
    file_name: file.fileName,
    mime_type: file.mimeType,
    size: file.size,
    source: file.source,
    ...(file.sourceProduct ? { from_app: file.sourceProduct, from_tool: file.sourceTool } : {}),
    created_at: file.createdAt,
    expires_at: file.expiresAt,
  };
}

function resourceLink(file: SuiteFileMeta): Record<string, unknown> {
  return {
    type: "resource_link",
    uri: `${FILE_URI_PREFIX}${file.id}`,
    name: file.fileName,
    mimeType: file.mimeType,
    size: file.size,
    description: `Foxden file ${file.id}; pass it to a tool as ${HANDLE_PREFIX}${file.id}`,
  };
}

function refusalText(r: PendingRefusal): string {
  if (r.code === "too_large") return `That file is over ${mb(MAX_FILE_BYTES)}, the most one file may be. Nothing was stored.`;
  if (r.code === "too_many_pending") {
    return (
      `You already have ${r.pending} uploads waiting for their bytes, the most at once. Finish one with its upload_url, ` +
      "or wait 15 minutes for the unused URLs to lapse, then ask again."
    );
  }
  const used = r.usedBytes !== undefined ? ` (${mb(r.usedBytes)} in use)` : "";
  return (
    `Your organisation's Foxden files are at their ${ORG_QUOTA_BYTES / (1024 * 1024 * 1024)} GB limit${used}. Nothing was stored; ` +
    "delete files you no longer need (foxden_list_files, then foxden_delete_file), or wait for old ones to expire."
  );
}

function stored(file: SuiteFileMeta, verb: string, extra = ""): unknown {
  const view = fileView(file);
  return {
    content: [
      {
        type: "text",
        text:
          `${verb} ${file.fileName} (${file.mimeType}, ${file.size} bytes) as ${file.id}. Hand it to a tool as ` +
          `"${HANDLE_PREFIX}${file.id}"; it expires ${file.expiresAt}.${extra}`,
      },
      resourceLink(file),
    ],
    structuredContent: view,
  };
}

/** Strict base64: whitespace allowed, nothing that is not base64, and the decoded size checked before decoding. */
function decodeBase64(raw: string, max: number): { ok: true; bytes: Buffer } | { ok: false; message: string } {
  const clean = raw.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) return { ok: false, message: "content_base64 is not base64." };
  if (Math.floor((clean.length * 3) / 4) > max + 2) return { ok: false, message: `content_base64 is over ${mb(max)}; use the upload_url instead (call without content).` };
  const bytes = Buffer.from(clean, "base64");
  if (bytes.length > max) return { ok: false, message: `content_base64 is over ${mb(max)}; use the upload_url instead (call without content).` };
  return { ok: true, bytes };
}

export interface FileToolDeps {
  store: FileStore;
  fetchSource?: (url: string, maxBytes: number) => Promise<SourceFetch>;
}

export async function uploadFileTool(args: Record<string, unknown>, deps: FileToolDeps): Promise<unknown> {
  if (typeof args.file_name !== "string" || !args.file_name.trim()) return toolError("foxden_upload_file needs file_name.");
  const fileName = safeFileName(args.file_name);
  const mimeHint = typeof args.mime_type === "string" ? args.mime_type.trim().toLowerCase().split(";")[0] : undefined;
  const given = (["content_text", "content_base64", "source_url"] as const).filter((k) => args[k] !== undefined);
  if (given.length > 1) return toolError("Give at most one of content_text, content_base64 and source_url.");
  for (const k of given) if (typeof args[k] !== "string") return toolError(`${k} must be a string.`);

  if (given.length === 0) {
    const pending = await deps.store.createPending({ fileName, ...(mimeHint ? { mimeHint } : {}) });
    if (!pending.ok) return toolError(refusalText(pending));
    const view = { ...fileView(pending.file), upload_url: pending.uploadUrl, upload_method: "PUT", upload_expires_at: pending.expiresAt };
    return {
      content: [
        {
          type: "text",
          text:
            `Upload the file's bytes with one PUT to upload_url, which works once until ${pending.expiresAt}:\n` +
            `curl -T <path> "${pending.uploadUrl}"\n` +
            `Its id is ${pending.file.id}; once uploaded, hand it to a tool as "${HANDLE_PREFIX}${pending.file.id}". ` +
            `At most ${mb(MAX_FILE_BYTES)}.`,
        },
      ],
      structuredContent: view,
    };
  }

  let bytes: Uint8Array;
  let source: FileSource = "upload";
  if (given[0] === "content_text") {
    bytes = Buffer.from(args.content_text as string, "utf8");
    if (bytes.length > INLINE_UPLOAD_MAX_BYTES) return toolError(`content_text is over ${mb(INLINE_UPLOAD_MAX_BYTES)}; use the upload_url instead (call without content).`);
  } else if (given[0] === "content_base64") {
    const decoded = decodeBase64(args.content_base64 as string, INLINE_UPLOAD_MAX_BYTES);
    if (!decoded.ok) return toolError(decoded.message);
    bytes = decoded.bytes;
  } else {
    const fetched = await (deps.fetchSource ?? fetchSourceUrl)(args.source_url as string, MAX_FILE_BYTES);
    if (!fetched.ok) return toolError(`${fetched.message} Nothing was stored.`);
    bytes = fetched.bytes;
    source = "url";
  }
  const created = await deps.store.create({ fileName, bytes, source, ...(mimeHint ? { mimeHint } : {}) });
  if (!created.ok) return toolError(refusalText(created));
  return stored(created.file, "Stored");
}

export async function writeFileTool(args: Record<string, unknown>, deps: FileToolDeps): Promise<unknown> {
  if (typeof args.file_name !== "string" || !args.file_name.trim()) return toolError("foxden_write_file needs file_name.");
  if (typeof args.content !== "string") return toolError("foxden_write_file needs content: the file's text.");
  const bytes = Buffer.from(args.content, "utf8");
  if (bytes.length > INLINE_UPLOAD_MAX_BYTES) return toolError(`content is over ${mb(INLINE_UPLOAD_MAX_BYTES)}; write it in parts, or upload it with foxden_upload_file's upload_url.`);
  const created = await deps.store.create({ fileName: safeFileName(args.file_name), bytes, source: "written" });
  if (!created.ok) return toolError(refusalText(created));
  return stored(created.file, "Wrote");
}

const fileIdOf = (args: Record<string, unknown>): string | null => {
  const raw = typeof args.file_id === "string" ? args.file_id.trim() : "";
  const id = raw.startsWith(HANDLE_PREFIX) ? raw.slice(HANDLE_PREFIX.length)
    : raw.startsWith(LEGACY_HANDLE_PREFIX) ? raw.slice(LEGACY_HANDLE_PREFIX.length)
    : raw.startsWith(FILE_URI_PREFIX) ? raw.slice(FILE_URI_PREFIX.length)
    : raw.startsWith(LEGACY_FILE_URI_PREFIX) ? raw.slice(LEGACY_FILE_URI_PREFIX.length)
    : raw;
  return FILE_ID.test(id) ? id : null;
};

const notYours = (id: string) =>
  toolError(`None of your Foxden files has the id ${id.slice(0, 64)} (it may have expired, or never finished uploading). foxden_list_files lists yours.`);

export async function downloadFileTool(args: Record<string, unknown>, deps: FileToolDeps): Promise<unknown> {
  const id = fileIdOf(args);
  if (!id) return toolError("foxden_download_file needs file_id: a fil_… id from foxden_list_files.");
  const meta = await deps.store.meta(id);
  if (!meta) return notYours(id);
  // Bytes too big to attach are never read: the answer is the link, and using it is the audited read.
  const found = meta.size <= MCP_INLINE_FILE_MAX_BYTES ? await deps.store.read(id, "download") : null;
  if (meta.size <= MCP_INLINE_FILE_MAX_BYTES && !found) return notYours(id);
  const file = found?.file ?? meta;
  const link = await deps.store.downloadUrl(id);
  const extra = { ...fileView(file), ...(link ? { download_url: link.url, download_expires_at: link.expiresAt } : {}) };
  const content = found ? { bytes: found.bytes } : { size: file.size };
  const result = toWireResult(fileToolResult({ ...content, mimeType: file.mimeType, fileName: file.fileName, url: link?.url ?? null }, extra));
  return { ...result, content: [...result.content, resourceLink(file)] };
}

export async function readFileTool(args: Record<string, unknown>, deps: FileToolDeps): Promise<unknown> {
  const id = fileIdOf(args);
  if (!id) return toolError("foxden_read_file needs file_id: a fil_… id from foxden_list_files.");
  if (args.pages !== undefined && (typeof args.pages !== "string" || !parsePages(args.pages))) return toolError('pages must be one page ("3") or a range ("2-5").');
  for (const k of ["offset", "max_chars"] as const) {
    if (args[k] !== undefined && (!Number.isInteger(args[k]) || (args[k] as number) < (k === "offset" ? 0 : 1))) return toolError(`${k} must be a whole number${k === "offset" ? "" : " of at least 1"}.`);
  }
  // What the type and size alone refuse is said before the bytes are fetched (or the read audited).
  // The metadata read is the ownership check, on every call, a window kept from an earlier one included.
  const meta = await deps.store.meta(id);
  if (!meta) return notYours(id);
  const opts = {
    ...(typeof args.pages === "string" ? { pages: args.pages } : {}),
    ...(typeof args.offset === "number" ? { offset: args.offset } : {}),
    ...(typeof args.max_chars === "number" ? { maxChars: args.max_chars } : {}),
  };
  const refused = unreadable(meta.mimeType, meta.size, opts);
  if (refused) return toolError(refused.message);
  // A later window of a document already parsed skips the bytes and the parse (`cachedFileText`).
  const key = documentKey(meta);
  let read = cachedFileText(key, meta.mimeType, opts);
  // A kept window skips the bytes, never the audit: it is recorded as a read like any other, of the file
  // `meta` just found to be the caller's (one metadata read per call).
  if (read) await deps.store.noteRead(meta, "read");
  if (!read) {
    if (!isTextMime(meta.mimeType) && readerBusy()) return toolError(READER_BUSY.message);
    const found = await deps.store.read(id, "read");
    if (!found) return notYours(id);
    read = await readFileText(found.bytes, found.file.mimeType, opts, key);
  }
  if (!read.ok) return toolError(read.message);
  const head = { file_id: id, file_name: meta.fileName, mime_type: meta.mimeType, size: meta.size };
  if ("pages" in read) {
    const more = read.to < read.totalPages ? ` Pages ${read.to + 1}-${read.totalPages} remain: ask for pages "${read.to + 1}-${Math.min(read.totalPages, read.to + 10)}".` : "";
    const body = read.pages.map((p) => `--- page ${p.page} ---\n${p.text}`).join("\n\n");
    return {
      content: [{ type: "text", text: `${meta.fileName}: pages ${read.from}-${read.to} of ${read.totalPages}.${more}\n\n${body}` }],
      structuredContent: { ...head, total_pages: read.totalPages, from_page: read.from, to_page: read.to },
    };
  }
  const more =
    read.nextOffset !== null
      ? ` More remains: call again with offset ${read.nextOffset}.`
      : read.cut
        ? ` The text stops here, at the most that is read of one document; get the rest with foxden_download_file.`
        : "";
  return {
    content: [
      {
        type: "text",
        text: `${meta.fileName}: characters ${read.offset}-${read.offset + read.text.length} of ${read.totalChars}.${more}\n\n${read.text}`,
      },
    ],
    structuredContent: { ...head, total_chars: read.totalChars, offset: read.offset, next_offset: read.nextOffset },
  };
}

export async function listFilesTool(args: Record<string, unknown>, deps: FileToolDeps): Promise<unknown> {
  const limit = clampLimit(args.limit, { fallback: LIST_FILES_DEFAULT, max: LIST_FILES_MAX });
  const cursor = typeof args.cursor === "string" && args.cursor ? args.cursor : null;
  const page = await deps.store.list({ limit, cursor });
  if ("invalidCursor" in page) return toolError("cursor is not one this server gave; list again without it.");
  const lines = page.files.length
    ? page.files.map((f) => `- ${f.id} ${f.fileName} (${f.mimeType}, ${f.size} bytes, ${f.source}${f.sourceProduct ? ` from ${f.sourceTool}` : ""}), expires ${f.expiresAt}`)
    : ["You have no Foxden files."];
  if (page.nextCursor) lines.push(`More: call again with cursor "${page.nextCursor}".`);
  return {
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { files: page.files.map(fileView), nextCursor: page.nextCursor },
  };
}

export async function deleteFileTool(args: Record<string, unknown>, deps: FileToolDeps): Promise<unknown> {
  const id = fileIdOf(args);
  if (!id) return toolError("foxden_delete_file needs file_id: a fil_… id from foxden_list_files.");
  if (!(await deps.store.remove(id))) return notYours(id);
  return { content: [{ type: "text", text: `Deleted ${id}.` }], structuredContent: { file_id: id, deleted: true } };
}

/** The six tools, by name; null for a name that is not one of them. */
export function runFileTool(name: string, args: Record<string, unknown>, deps: FileToolDeps): Promise<unknown> | null {
  switch (name) {
    case UPLOAD_FILE_TOOL_NAME:
      return uploadFileTool(args, deps);
    case DOWNLOAD_FILE_TOOL_NAME:
      return downloadFileTool(args, deps);
    case READ_FILE_TOOL_NAME:
      return readFileTool(args, deps);
    case WRITE_FILE_TOOL_NAME:
      return writeFileTool(args, deps);
    case LIST_FILES_TOOL_NAME:
      return listFilesTool(args, deps);
    case DELETE_FILE_TOOL_NAME:
      return deleteFileTool(args, deps);
    default:
      return null;
  }
}

/** What one request may still expand from handles (`HANDLE_REQUEST_MAX_BYTES`), shared by a batch's calls. */
export interface HandleBudget {
  left: number;
}

export const newHandleBudget = (): HandleBudget => ({ left: HANDLE_REQUEST_MAX_BYTES });

/** Whether any string in `value` is a whole handle. */
export function hasHandles(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (typeof value === "string") return HANDLE.test(value);
  if (Array.isArray(value)) return value.some((v) => hasHandles(v, depth + 1));
  if (typeof value === "object" && value !== null) return Object.values(value).some((v) => hasHandles(v, depth + 1));
  return false;
}

export type Expanded = { ok: true; args: Record<string, unknown>; bytes: number } | { ok: false; message: string };

/**
 * `args` with every string whose whole value is `foxden-file:<id>` (the pre-rename `codefox-file:<id>`
 * taken too) replaced by that file's bytes as
 * base64, read through the caller's own store (so another person's id is simply not found). Each
 * distinct file is read once. Every handle's size is checked against the request's budget, and
 * reserved from it, from the store's metadata before any bytes are read: a request that would go past
 * it reads (and audits) nothing, and a batch's concurrent calls never hold more than the budget between
 * them. A tool with a known ceiling (`HANDLE_TOOL_MAX_BYTES`) is held to it the same way, from the
 * metadata; any other product's limit is still the product's: an over-sized file reaches it and its
 * refusal comes back as it wrote it.
 */
export async function expandHandles(
  args: Record<string, unknown>,
  store: FileStore,
  budget: HandleBudget,
  context: { product: string; tool: string },
): Promise<Expanded> {
  if (!hasHandles(args)) return { ok: true, args, bytes: 0 };
  const ids = new Set<string>();
  const collect = (value: unknown, depth: number): void => {
    if (depth > 32) return;
    if (typeof value === "string") {
      const m = HANDLE.exec(value);
      if (m) ids.add(m[1]!);
    } else if (Array.isArray(value)) value.forEach((v) => collect(v, depth + 1));
    else if (typeof value === "object" && value !== null) Object.values(value).forEach((v) => collect(v, depth + 1));
  };
  collect(args, 0);
  const notFound = (id: string) =>
    `${HANDLE_PREFIX}${id} is not one of your Foxden files (it may have expired). Nothing was sent to the app; foxden_list_files lists yours.`;

  const ceiling = HANDLE_TOOL_MAX_BYTES[context.tool];
  let total = 0;
  for (const id of ids) {
    const meta = await store.meta(id);
    if (!meta) return { ok: false, message: notFound(id) };
    total += meta.size;
    if (ceiling !== undefined && total > ceiling) {
      return {
        ok: false,
        message:
          `${context.tool} takes a file of at most ${mb(ceiling)}, and ${ids.size > 1 ? "these files come to at least" : `${HANDLE_PREFIX}${id} is`} ` +
          `${mb(total)}. Nothing was sent to the app.`,
      };
    }
    if (total > budget.left) {
      return {
        ok: false,
        message:
          `${HANDLE_PREFIX}${id} would take this request past the ${mb(HANDLE_REQUEST_MAX_BYTES)} that handles may carry at once. ` +
          "Nothing was sent; send the calls that carry files one at a time.",
      };
    }
  }
  // Reserved in the same tick as the last check, so a batch's other calls see it before they read.
  budget.left -= total;

  const b64 = new Map<string, string>();
  for (const id of ids) {
    const found = await store.read(id, "handle", context);
    if (!found) {
      budget.left += total;
      return { ok: false, message: notFound(id) };
    }
    b64.set(id, Buffer.from(found.bytes).toString("base64"));
  }
  const replace = (value: unknown, depth: number): unknown => {
    if (depth > 32) return value;
    if (typeof value === "string") {
      const m = HANDLE.exec(value);
      return m ? (b64.get(m[1]!) ?? value) : value;
    }
    if (Array.isArray(value)) return value.map((v) => replace(v, depth + 1));
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v, depth + 1)]));
    }
    return value;
  };
  return { ok: true, args: replace(args, 0) as Record<string, unknown>, bytes: total };
}

/** A name for a captured blob: the result's `fileName` when it has one file, else the resource URI's last segment. */
function capturedName(uri: unknown, single: boolean, structured: Record<string, unknown> | null): string {
  if (single && typeof structured?.fileName === "string") return safeFileName(structured.fileName);
  if (typeof uri === "string") {
    try {
      const last = new URL(uri).pathname.split("/").filter(Boolean).pop();
      if (last) return safeFileName(decodeURIComponent(last));
    } catch {
      // not a URL: fall through
    }
  }
  return "file";
}

/**
 * A product's successful result, with each embedded resource `blob` kept as a `captured` file: a
 * `resource_link` block added for each, and `foxden_file_id` (and `foxden_file_ids` when there are
 * several) in `structuredContent`. The product's own blocks are left as they are. `structuredContent`
 * is only extended when the tool is known to declare no `outputSchema` (`hasOutputSchema` answers
 * false), so a client validating against one never sees a field it did not promise. Declared, or not
 * known (its listing could not be read), the id goes in a text block beside the link instead.
 */
export async function captureFiles(
  result: unknown,
  store: FileStore,
  context: { product: string; tool: string; hasOutputSchema: () => Promise<boolean | null> },
): Promise<unknown> {
  if (typeof result !== "object" || result === null) return result;
  const r = result as { content?: unknown; structuredContent?: unknown; isError?: unknown };
  if (r.isError === true || !Array.isArray(r.content)) return result;
  const blobs = r.content.filter(
    (c): c is { type: "resource"; resource: { uri?: unknown; mimeType?: unknown; blob: string } } =>
      typeof c === "object" && c !== null && (c as { type?: unknown }).type === "resource" &&
      typeof (c as { resource?: { blob?: unknown } }).resource?.blob === "string",
  );
  if (!blobs.length) return result;
  const structured = typeof r.structuredContent === "object" && r.structuredContent !== null && !Array.isArray(r.structuredContent)
    ? (r.structuredContent as Record<string, unknown>)
    : null;
  const ids: string[] = [];
  const extra: unknown[] = [];
  for (const block of blobs) {
    const decoded = decodeBase64(block.resource.blob, MAX_FILE_BYTES);
    if (!decoded.ok) continue;
    const created = await store
      .create({
        fileName: capturedName(block.resource.uri, blobs.length === 1, structured),
        bytes: decoded.bytes,
        source: "captured",
        product: context.product,
        tool: context.tool,
        ...(typeof block.resource.mimeType === "string" ? { mimeHint: block.resource.mimeType } : {}),
      })
      .catch(() => null);
    if (created?.ok) {
      ids.push(created.file.id);
      extra.push(resourceLink(created.file));
    } else {
      extra.push({
        type: "text",
        text: `This file was not kept in your Foxden files${created && !created.ok ? `: ${refusalText(created)}` : "."}`,
      });
    }
  }
  if (!extra.length) return result;
  const out: Record<string, unknown> = { ...(result as Record<string, unknown>), content: [...r.content, ...extra] };
  if (!ids.length) return out;
  if ((await context.hasOutputSchema().catch(() => null)) === false) {
    // Both spellings for now, while the rename settles: a client
    // written against the old key keeps working, and a later pass drops it.
    out.structuredContent = {
      ...(structured ?? {}),
      foxden_file_id: ids[0],
      codefox_file_id: ids[0],
      ...(ids.length > 1 ? { foxden_file_ids: ids, codefox_file_ids: ids } : {}),
    };
  } else {
    out.content = [
      ...(out.content as unknown[]),
      { type: "text", text: `Kept in your Foxden files: foxden_file_id ${ids.join(", ")}. Hand one to a tool as "${HANDLE_PREFIX}<id>".` },
    ];
  }
  return out;
}

export const RESOURCE_PAGE = 50;

export const FILE_RESOURCE_TEMPLATE = {
  uriTemplate: `${FILE_URI_PREFIX}{id}`,
  name: "foxden-file",
  title: "One of your Foxden files",
  description: "A file in your Foxden files, by its id (fil_…).",
};

/** `resources/list`: the caller's files, newest first, a page at a time. */
export async function listFileResources(params: Record<string, unknown>, store: FileStore): Promise<{ ok: true; result: unknown } | { ok: false; message: string }> {
  const cursor = typeof params.cursor === "string" && params.cursor ? params.cursor : null;
  const page = await store.list({ limit: RESOURCE_PAGE, cursor });
  if ("invalidCursor" in page) return { ok: false, message: "Invalid cursor" };
  return {
    ok: true,
    result: {
      resources: page.files.map((f) => ({
        uri: `${FILE_URI_PREFIX}${f.id}`,
        name: f.fileName,
        mimeType: f.mimeType,
        size: f.size,
        description: `${f.source === "captured" ? `From ${f.sourceTool}` : `Your ${f.source} file`}; expires ${f.expiresAt}`,
      })),
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
    },
  };
}

/** `resources/read` of `foxden://files/<id>`: text as text, anything else as a blob, up to the inline size. */
export async function readFileResource(
  params: Record<string, unknown>,
  store: FileStore,
): Promise<{ ok: true; result: unknown } | { ok: false; code: number; message: string }> {
  const uri = typeof params.uri === "string" ? params.uri : "";
  // Either spelling of the prefix reads: a client of the rename may hold a `codefox://` URI it listed before.
  const id = uri.startsWith(FILE_URI_PREFIX)
    ? uri.slice(FILE_URI_PREFIX.length)
    : uri.startsWith(LEGACY_FILE_URI_PREFIX)
      ? uri.slice(LEGACY_FILE_URI_PREFIX.length)
      : "";
  if (!FILE_ID.test(id)) return { ok: false, code: -32002, message: `Resource not found: ${uri.slice(0, 120)}` };
  const meta = await store.meta(id);
  if (!meta) return { ok: false, code: -32002, message: `Resource not found: ${uri.slice(0, 120)}` };
  if (meta.size > MCP_INLINE_FILE_MAX_BYTES) {
    const link = await store.downloadUrl(id);
    return {
      ok: true,
      result: {
        contents: [
          {
            uri,
            mimeType: "text/plain",
            text:
              `${meta.fileName} is ${mb(meta.size)}, over the ${mb(MCP_INLINE_FILE_MAX_BYTES)} a resource read carries.` +
              (link ? ` Download it once, until ${link.expiresAt}: ${link.url}` : ""),
          },
        ],
      },
    };
  }
  const found = await store.read(id, "resource");
  if (!found) return { ok: false, code: -32002, message: `Resource not found: ${uri.slice(0, 120)}` };
  const content = isTextMime(found.file.mimeType)
    ? { uri, mimeType: found.file.mimeType, text: Buffer.from(found.bytes).toString("utf8") }
    : { uri, mimeType: found.file.mimeType, blob: Buffer.from(found.bytes).toString("base64") };
  return { ok: true, result: { contents: [content] } };
}
