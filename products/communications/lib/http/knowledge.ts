import { z } from "zod/v3";
import { AppError } from "@/lib/errors";
import type { ImportKnowledgeInput } from "@/lib/knowledge/types";

export const MAX_MULTIPART_BYTES = 6 * 1024 * 1024;
export const MAX_KNOWLEDGE_FILE_BYTES = 5 * 1024 * 1024;

const id = z.string().uuid();
const integer = (minimum: number) => z.preprocess(
  (value) => typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value,
  z.number().int().min(minimum),
);
const optionalInt = integer(0).optional();

export const knowledgeIdInputSchema = z.object({ id }).strict();
// `download_knowledge_original`'s argument: the same ID, described for the agent reading the tool list.
export const knowledgeVersionDownloadToolInputSchema = z.object({
  id: id.describe("The knowledge version's ID, from get_knowledge_source's versions."),
}).strict();

export const knowledgeListInputSchema = z.object({
  inboxId: id.optional(),
  cursor: id.optional(),
}).strict();

export const knowledgeSourceQueryInputSchema = z.object({
  beforeVersion: integer(1).optional(),
}).strict();
export const knowledgeSourceInputSchema = knowledgeIdInputSchema.extend(knowledgeSourceQueryInputSchema.shape).strict();

export const knowledgeVersionQueryInputSchema = z.object({
  offset: optionalInt,
}).strict();
export const knowledgeVersionInputSchema = knowledgeIdInputSchema.extend(knowledgeVersionQueryInputSchema.shape).strict();

export const knowledgeSearchInputSchema = z.object({
  inboxId: id,
  query: z.string().trim().min(1).max(200),
  audience: z.enum(["external", "internal"]),
}).strict();

export const knowledgePassageSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(200),
}).strict();

export const publishKnowledgeInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  effectiveFrom: z.string().datetime({ offset: true }),
  effectiveUntil: z.string().datetime({ offset: true }).nullable(),
  supersedesVersionId: id.nullable(),
}).strict();

export const withdrawKnowledgeInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
}).strict();

// The MCP forms of the three knowledge writes. `id` is the version id the path carries over HTTP.
export const knowledgePublishToolInputSchema = publishKnowledgeInputSchema.extend({ id });
export const knowledgeWithdrawToolInputSchema = withdrawKnowledgeInputSchema.extend({ id });

/**
 * Importing a source over MCP: the multipart upload's fields, with the file as base64 `content` instead of a part.
 *
 * `expectedRevision` is optional here for the same reason it is optional in the upload — a first version has no
 * revision to state — and it is *not* defaulted: `importKnowledge` compares what arrives against the source's
 * actual revision, so a `sourceId` sent without one is refused with `knowledge_changed` rather than clobbering a
 * version somebody else added. The `max` is the service's own 5 MiB ceiling expressed in base64 characters; in
 * practice the MCP transport's 64 KiB body cap bites first, which keeps a PDF import a Settings action.
 */
export const knowledgeImportToolInputSchema = z.object({
  inboxId: id,
  sourceId: id.optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  title: z.string().trim().min(1).max(200),
  audience: z.enum(["external", "internal"]),
  filename: z.string().trim().min(1).max(255),
  mediaType: z.string().trim().max(100),
  content: z.string().base64().max(Math.ceil(MAX_KNOWLEDGE_FILE_BYTES / 3) * 4),
}).strict();

const uploadFields = z.object({
  inboxId: id,
  sourceId: id.optional(),
  expectedRevision: integer(0).optional(),
  title: z.string().trim().min(1).max(200),
  audience: z.enum(["external", "internal"]),
}).strict();

function invalidUpload(message = "Upload fields are invalid."): AppError {
  return new AppError("invalid_knowledge", 400, message);
}

async function boundedMultipartForm(request: Request): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType) || !/boundary\s*=/i.test(contentType)) {
    throw new AppError("unsupported_media_type", 415, "Content-Type must be multipart/form-data.");
  }
  const declaredHeader = request.headers.get("content-length");
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  if (declared !== null && Number.isFinite(declared) && declared > MAX_MULTIPART_BYTES) {
    throw new AppError("request_too_large", 413, "Multipart request body exceeds 6 MiB.");
  }
  if (!request.body) throw invalidUpload("A multipart request body is required.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_MULTIPART_BYTES) {
      await reader.cancel();
      throw new AppError("request_too_large", 413, "Multipart request body exceeds 6 MiB.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return await new Request(request.url, { method: "POST", headers: { "content-type": contentType }, body: bytes }).formData();
  } catch {
    throw invalidUpload("Multipart request body is invalid.");
  }
}

export async function readKnowledgeUpload(request: Request): Promise<ImportKnowledgeInput> {
  const form = await boundedMultipartForm(request);
  const allowed = new Set(["inboxId", "sourceId", "expectedRevision", "title", "audience", "file"]);
  const values = new Map<string, FormDataEntryValue[]>();
  for (const [key, value] of form.entries()) {
    if (!allowed.has(key)) throw invalidUpload();
    const entries = values.get(key) ?? [];
    entries.push(value);
    values.set(key, entries);
  }
  if ([...values.values()].some((entries) => entries.length !== 1)) throw invalidUpload("Upload fields must appear exactly once.");
  const file = values.get("file")?.[0];
  if (!(file instanceof File)) throw invalidUpload("Upload exactly one file.");
  if (file.size > MAX_KNOWLEDGE_FILE_BYTES) throw invalidUpload("Upload a non-empty file of at most 5 MB.");

  const raw = Object.fromEntries([...values.entries()]
    .filter(([key]) => key !== "file")
    .map(([key, entries]) => [key, typeof entries[0] === "string" ? entries[0] : undefined]));
  const input = uploadFields.parse(raw);
  return {
    ...input,
    filename: file.name,
    mediaType: file.type,
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}
