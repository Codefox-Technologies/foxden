import { MCP_INLINE_FILE_MAX_BYTES, fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { toWireResult } from "@codefox/shared/mcp/server.ts";
import {
  cachedFileText,
  documentKey,
  isTextMime,
  READER_BUSY,
  readerBusy,
  readFileText,
  type ReadText,
  safeFileName,
  unreadable,
} from "./file-content";
import { toolError } from "./results";
import { fetchSourceUrl } from "./source-url";

/**
 * The store (`modules/suite-files/service.ts`) is reached through the `FileStore` port, scoped to one caller:
 * only the owner reads, lists or deletes a file, and every create, read and delete is audited. Pure apart from
 * the port.
 */

/** Also the `suite_files_size_ck` constraint. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const ORG_QUOTA_BYTES = 1024 * 1024 * 1024;
/** The event router's hourly purge deletes it after. */
export const FILE_TTL_MS = 7 * 24 * 60 * 60_000;
/** Single-use too. */
export const TRANSFER_TOKEN_TTL_MS = 15 * 60_000;
export const HANDLE_PREFIX = "foxden-file:";
export const FILE_URI_PREFIX = "foxden://files/";
/** A client may still hold one spelled `codefox`. */
const FILE_REF = /^(?:(?:foxden|codefox)-file:|(?:foxden|codefox):\/\/files\/)?(fil_[a-z0-9]{1,60})$/;
const fileIdIn = (raw: unknown): string | null => (typeof raw === "string" ? (FILE_REF.exec(raw.trim())?.[1] ?? null) : null);

export type FileSource = "upload" | "url" | "written" | "captured";
export type FileReadPurpose = "download" | "read" | "handle" | "resource";

/** Never its bytes. */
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
/** The store's, or this person already at the most uploads waiting at once. */
export type PendingRefusal = CreateRefusal | { ok: false; code: "too_many_pending"; pending: number };

export interface FileStore {
  /** The store sniffs the type; `mimeHint` is believed only for a text subtype. */
  create(input: {
    fileName: string;
    bytes: Uint8Array;
    source: FileSource;
    mimeHint?: string;
    product?: string;
    tool?: string;
  }): Promise<{ ok: true; file: SuiteFileMeta; reused?: boolean } | CreateRefusal>;
  createPending(input: { fileName: string; mimeHint?: string }): Promise<
    { ok: true; file: SuiteFileMeta; uploadUrl: string; expiresAt: string } | PendingRefusal
  >;
  /** Audited as a read; null for anyone else's, expired or unknown. */
  read(id: string, purpose: FileReadPurpose, context?: { product?: string; tool?: string }): Promise<{ file: SuiteFileMeta; bytes: Uint8Array } | null>;
  /** Without bytes, unaudited: for listing and links. */
  meta(id: string): Promise<SuiteFileMeta | null>;
  /**
   * A window of text kept from an earlier read is still a read. `file` must be what `meta` answered in the same
   * call: that was the ownership check.
   */
  noteRead(file: SuiteFileMeta, purpose: FileReadPurpose): Promise<void>;
  list(input: { limit: number; cursor?: string | null }): Promise<{ files: SuiteFileMeta[]; nextCursor: string | null } | { invalidCursor: true }>;
  remove(id: string): Promise<boolean>;
  /** Single-use, for the caller's own live file. */
  downloadUrl(id: string): Promise<{ url: string; expiresAt: string } | null>;
}

export const mb = (n: number) => `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`;

export const UPLOAD_FILE_TOOL_NAME = "foxden_upload_file";
const DOWNLOAD_FILE_TOOL_NAME = "foxden_download_file";

const FILE_ID_PROP = { type: "string", description: "The file id (fil_…), from the tool that made it, or foxden files in foxden_shell" } as const;

const LIMITS =
  `Files are kept ${FILE_TTL_MS / (24 * 60 * 60_000)} days, at most ${mb(MAX_FILE_BYTES)} each and ` +
  `${ORG_QUOTA_BYTES / (1024 * 1024 * 1024)} GB per organisation.`;

const UPLOAD_FILE_TOOL = {
  name: UPLOAD_FILE_TOOL_NAME,
  title: "Upload a file to your Foxden files",
  description:
    'Put a file in your Foxden files and get its id. Any app\'s tool takes it as "foxden-file:<id>", and the bytes never pass through you. ' +
    `Give one of content_text, content_base64 (up to ${mb(MCP_INLINE_FILE_MAX_BYTES)}) or source_url. With none of them the answer is an upload_url ` +
    `for curl -T <path>, good once within ${TRANSFER_TOKEN_TTL_MS / 60_000} minutes. ${LIMITS}`,
  inputSchema: {
    type: "object",
    properties: {
      file_name: { type: "string", description: "Its name: report.pdf" },
      mime_type: { type: "string", description: "Only to tell text formats apart (text/csv, text/markdown)" },
      content_text: { type: "string", description: "Its text" },
      content_base64: { type: "string", description: "Its bytes, as base64" },
      source_url: { type: "string", description: "A public https address to fetch it from" },
    },
    required: ["file_name"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};

const DOWNLOAD_FILE_TOOL = {
  name: DOWNLOAD_FILE_TOOL_NAME,
  title: "Download one of your Foxden files",
  description:
    `Get one of your Foxden files out: its bytes with the answer up to ${mb(MCP_INLINE_FILE_MAX_BYTES)}, and a download_url that works once, within ` +
    `${TRANSFER_TOKEN_TTL_MS / 60_000} minutes. To hand a file to another app give that tool "foxden-file:<id>"; to read a document's words use foxden read in foxden_shell.`,
  inputSchema: {
    type: "object",
    properties: { file_id: FILE_ID_PROP },
    required: ["file_id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: false },
};

export const FILE_TOOLS = [UPLOAD_FILE_TOOL, DOWNLOAD_FILE_TOOL];
export const FILE_TOOL_NAMES: ReadonlySet<string> = new Set(FILE_TOOLS.map((t) => t.name));

function fileView(file: SuiteFileMeta): Record<string, unknown> {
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

export function resourceLink(file: SuiteFileMeta): Record<string, unknown> {
  return {
    type: "resource_link",
    uri: `${FILE_URI_PREFIX}${file.id}`,
    name: file.fileName,
    mimeType: file.mimeType,
    size: file.size,
    description: `Foxden file ${file.id}; pass it to a tool as ${HANDLE_PREFIX}${file.id}`,
  };
}

export function refusalText(r: PendingRefusal): string {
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
    "delete files you no longer need (in foxden_shell: foxden files, then rm /files/<name>), or wait for old ones to expire."
  );
}

function stored(file: SuiteFileMeta): unknown {
  return {
    content: [
      {
        type: "text",
        text:
          `Stored ${file.fileName} (${file.mimeType}, ${file.size} bytes) as ${file.id}. Hand it to a tool as ` +
          `"${HANDLE_PREFIX}${file.id}"; it expires ${file.expiresAt}.`,
      },
      resourceLink(file),
    ],
    structuredContent: fileView(file),
  };
}

/** Strict: whitespace allowed, nothing that is not base64, and the decoded size checked before decoding. */
export function decodeBase64(raw: string, max: number): { ok: true; bytes: Buffer } | { ok: false; message: string } {
  const clean = raw.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) return { ok: false, message: "content_base64 is not base64." };
  if (Math.floor((clean.length * 3) / 4) > max + 2) return { ok: false, message: `content_base64 is over ${mb(max)}; use the upload_url instead (call without content).` };
  const bytes = Buffer.from(clean, "base64");
  if (bytes.length > max) return { ok: false, message: `content_base64 is over ${mb(max)}; use the upload_url instead (call without content).` };
  return { ok: true, bytes };
}

async function uploadFileTool(args: Record<string, unknown>, store: FileStore): Promise<unknown> {
  if (typeof args.file_name !== "string" || !args.file_name.trim()) return toolError("foxden_upload_file needs file_name.");
  const fileName = safeFileName(args.file_name);
  const mimeHint = typeof args.mime_type === "string" ? args.mime_type.trim().toLowerCase().split(";")[0] : undefined;
  const given = (["content_text", "content_base64", "source_url"] as const).filter((k) => args[k] !== undefined);
  if (given.length > 1) return toolError("Give at most one of content_text, content_base64 and source_url.");
  for (const k of given) if (typeof args[k] !== "string") return toolError(`${k} must be a string.`);

  if (given.length === 0) {
    const pending = await store.createPending({ fileName, ...(mimeHint ? { mimeHint } : {}) });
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
    if (bytes.length > MCP_INLINE_FILE_MAX_BYTES) return toolError(`content_text is over ${mb(MCP_INLINE_FILE_MAX_BYTES)}; use the upload_url instead (call without content).`);
  } else if (given[0] === "content_base64") {
    const decoded = decodeBase64(args.content_base64 as string, MCP_INLINE_FILE_MAX_BYTES);
    if (!decoded.ok) return toolError(decoded.message);
    bytes = decoded.bytes;
  } else {
    const fetched = await fetchSourceUrl(args.source_url as string, MAX_FILE_BYTES);
    if (!fetched.ok) return toolError(`${fetched.message} Nothing was stored.`);
    bytes = fetched.bytes;
    source = "url";
  }
  const created = await store.create({ fileName, bytes, source, ...(mimeHint ? { mimeHint } : {}) });
  if (!created.ok) return toolError(refusalText(created));
  return stored(created.file);
}

const notYours = (id: string) =>
  toolError(`None of your Foxden files has the id ${id.slice(0, 64)} (it may have expired, or never finished uploading). foxden files, in foxden_shell, lists yours.`);

async function downloadFileTool(args: Record<string, unknown>, store: FileStore): Promise<unknown> {
  const id = fileIdIn(args.file_id);
  if (!id) return toolError("foxden_download_file needs file_id: a fil_… id.");
  const meta = await store.meta(id);
  if (!meta) return notYours(id);
  // Bytes too big to attach are never read: the answer is the link, and using it is the audited read.
  const found = meta.size <= MCP_INLINE_FILE_MAX_BYTES ? await store.read(id, "download") : null;
  if (meta.size <= MCP_INLINE_FILE_MAX_BYTES && !found) return notYours(id);
  const file = found?.file ?? meta;
  const link = await store.downloadUrl(id);
  const extra = { ...fileView(file), ...(link ? { download_url: link.url, download_expires_at: link.expiresAt } : {}) };
  const content = found ? { bytes: found.bytes } : { size: file.size };
  const result = toWireResult(fileToolResult({ ...content, mimeType: file.mimeType, fileName: file.fileName, url: link?.url ?? null }, extra));
  return { ...result, content: [...result.content, resourceLink(file)] };
}

/** `pages` ("3", "2-5") reads a PDF's pages. */
export async function documentText(store: FileStore, id: string, pages?: string): Promise<ReadText | { ok: false; message: string }> {
  const opts = pages === undefined ? {} : { pages };
  const meta = await store.meta(id);
  if (!meta) return { ok: false, message: "no such file" };
  // Before the bytes are fetched.
  const refused = unreadable(meta.mimeType, meta.size, opts);
  if (refused) return refused;
  const key = documentKey(meta);
  let read = cachedFileText(key, meta.mimeType, opts);
  // A kept text skips the bytes, never the audit.
  if (read) await store.noteRead(meta, "read");
  if (!read) {
    if (!isTextMime(meta.mimeType) && readerBusy()) return READER_BUSY;
    const found = await store.read(id, "read");
    if (!found) return { ok: false, message: "no such file" };
    read = await readFileText(found.bytes, found.file.mimeType, opts, key);
  }
  return read;
}

export const runFileTool = (name: string, args: Record<string, unknown>, store: FileStore): Promise<unknown> =>
  name === UPLOAD_FILE_TOOL_NAME ? uploadFileTool(args, store) : downloadFileTool(args, store);

const RESOURCE_PAGE = 50;

export const FILE_RESOURCE_TEMPLATE = {
  uriTemplate: `${FILE_URI_PREFIX}{id}`,
  name: "foxden-file",
  title: "One of your Foxden files",
  description: "A file in your Foxden files, by its id (fil_…).",
};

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

/** Text as text, anything else as a blob, up to the inline size. */
export async function readFileResource(
  params: Record<string, unknown>,
  store: FileStore,
): Promise<{ ok: true; result: unknown } | { ok: false; code: number; message: string }> {
  const uri = typeof params.uri === "string" ? params.uri : "";
  const missing = { ok: false, code: -32002, message: `Resource not found: ${uri.slice(0, 120)}` } as const;
  const id = uri.includes("://files/") ? fileIdIn(uri) : null;
  if (!id) return missing;
  const meta = await store.meta(id);
  if (!meta) return missing;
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
  if (!found) return missing;
  const content = isTextMime(found.file.mimeType)
    ? { uri, mimeType: found.file.mimeType, text: Buffer.from(found.bytes).toString("utf8") }
    : { uri, mimeType: found.file.mimeType, blob: Buffer.from(found.bytes).toString("base64") };
  return { ok: true, result: { contents: [content] } };
}
