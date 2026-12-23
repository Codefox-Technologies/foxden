import { isEmailAddress } from "@codefox/shared/email/address.ts";
import "server-only";
import { newId } from "../ids";
import { createHash } from "node:crypto";
import { access, open, writeFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { isVisibility } from "@codefox/shared/access";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { recordActivity } from "../activity";
import { arabicEnabled } from "../arabic";
import { ARABIC_OFF } from "../arabic-core";
import type { SessionCtx } from "../auth";
import {
  existingImportsByKeys,
  getMeetingById,
  getUsersByEmails,
  listImportsForUser,
  upsertMeeting,
} from "../db";
import { isOrgEmail } from "../attendees";
import { domainOf } from "../tenancy";
import { publish } from "../live";
import { getOrgSettings } from "../org-settings";
import { playgroundOn } from "../playground";
import type { ImportSourceKind, InvitedAttendee, Meeting, MeetingVisibility } from "../types";
import {
  IMPORT_CHUNK_BYTES,
  IMPORT_MAX_ATTENDEES,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_DURATION_SEC,
  IMPORT_MAX_ITEMS,
  type CreateImportsRequest,
  type CreateImportsResponse,
  type ImportItemInput,
  type ImportSourcesState,
  type ImportSummary,
  type ListImportsResponse,
  type UploadChunkConflict,
  type UploadChunkResponse,
} from "./contract";
import { enqueueImport, NO_LONGER_FETCHED } from "./queue";
import { ensureMeetingDir, freeScratchBytes, NOT_ENOUGH_SPACE, uploadFilePath } from "./scratch";
import { isPlaceholderTitle, titleFromFileName, uploadSourceKey } from "./sources";

/** Shared by the web routes and the MCP tools, so both follow the same rules. */

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * The whole request crosses the edge's 25 MB limit and base64 adds a third: 18 MB of file is 24 MB on the
 * wire. A bigger file goes up in chunks through `upload_recording`.
 */
export const IMPORT_BASE64_MAX_BYTES = 18 * 1024 * 1024;

/** The playground cannot bound what a stranger uploads or how much is transcribed. */
export const PLAYGROUND_IMPORT_REFUSAL =
  "Importing recordings is turned off on the playground: it cannot limit how large a file or how much audio one person sends.";

function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status });
}

function refusal(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

/** `ARCTIC_IMPORTS=off`: for an install open to strangers that is not a playground. */
export const IMPORTS_OFF_REFUSAL = "Importing recordings is turned off on this server.";

function importsRefused(): NextResponse | null {
  if (playgroundOn()) return refusal(PLAYGROUND_IMPORT_REFUSAL, 403);
  return process.env.ARCTIC_IMPORTS?.trim().toLowerCase() === "off" ? refusal(IMPORTS_OFF_REFUSAL, 403) : null;
}

const isUploadKind = (kind: ImportSourceKind | undefined) => kind === "upload" || kind === "recording";

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

function toSummary(m: Meeting): ImportSummary {
  const imp = m.import!;
  return {
    meetingId: m.id,
    title: m.title,
    kind: imp.kind,
    state: imp.state,
    name: imp.name,
    ...(imp.sourceUrl ? { sourceUrl: imp.sourceUrl } : {}),
    ...(imp.sizeBytes !== undefined ? { sizeBytes: imp.sizeBytes } : {}),
    ...(imp.receivedBytes !== undefined ? { receivedBytes: imp.receivedBytes } : {}),
    ...(imp.error ? { error: imp.error } : {}),
    startedAt: m.startedAt,
    ...(m.durationSec > 0 ? { durationSec: m.durationSec } : {}),
    requestedAt: imp.requestedAt,
    updatedAt: imp.updatedAt,
  };
}

/** An import is its person's alone, whatever the meeting's sharing. */
async function ownImport(ctx: SessionCtx, id: string): Promise<Meeting | null> {
  const m = await getMeetingById(id);
  if (!m?.import || m.createdBy !== ctx.userId || m.orgId !== ctx.orgId) return null;
  return m;
}

export async function listImports(ctx: SessionCtx): Promise<Response> {
  const refused = importsRefused();
  if (refused) return refused;
  const since = new Date(Date.now() - RECENT_MS).toISOString();
  const rows = await listImportsForUser(ctx.userId, ctx.orgId, since);
  const sources: ImportSourcesState = {
    upload: { maxBytes: IMPORT_MAX_BYTES, chunkBytes: IMPORT_CHUNK_BYTES, maxDurationSec: IMPORT_MAX_DURATION_SEC },
    arabic: arabicEnabled(),
  };
  const body: ListImportsResponse = { sources, imports: rows.map(toSummary) };
  return json(body);
}

interface Candidate {
  kind: ImportSourceKind;
  name: string;
  sourceKey: string;
  mimeType?: string;
  sizeBytes?: number;
  startedAt?: string;
}

function isoOrNull(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Clock skew between a phone and this server is not "the future". */
const FUTURE_SLACK_MS = 5 * 60_000;
const inFuture = (iso: string) => Date.parse(iso) > Date.now() + FUTURE_SLACK_MS;

function sizeWords(bytes: number): string {
  return `${Math.round(bytes / 1024 ** 3)} GB`;
}

/**
 * Members are told apart by the importer's own domain, as calendar sync does. Null when the list is malformed:
 * refuse the request rather than half apply it.
 */
async function attendeesOf(raw: unknown, importerEmail: string, orgId: string): Promise<InvitedAttendee[] | null> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > IMPORT_MAX_ATTENDEES) return null;
  const emails: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") return null;
    const email = v.trim().toLowerCase();
    if (!isEmailAddress(email)) return null;
    if (!emails.includes(email)) emails.push(email);
  }
  if (emails.length === 0) return [];
  const own = domainOf(importerEmail);
  const users = new Map((await getUsersByEmails(emails, orgId)).map((u) => [u.email.toLowerCase(), u]));
  return emails.map((email) => {
    const u = users.get(email);
    return {
      email,
      responseStatus: "accepted",
      isOrgMember: isOrgEmail(email, own),
      ...(u ? { userId: u.id, ...(u.name ? { displayName: u.name } : {}), ...(u.image ? { image: u.image } : {}) } : {}),
    };
  });
}

async function createImportsCore(
  ctx: SessionCtx,
  body: CreateImportsRequest,
  opts: { uploadKeyExtra?: string } = {},
): Promise<Response | CreateImportsResponse> {
  const items = Array.isArray(body?.items) ? (body.items as ImportItemInput[]) : null;
  if (!items || items.length === 0) return refusal("items must be a list of recordings to import", 400);
  if (items.length > IMPORT_MAX_ITEMS) return refusal(`At most ${IMPORT_MAX_ITEMS} recordings at a time.`, 400);

  if (body.visibility !== undefined && !isVisibility(body.visibility)) {
    return refusal("visibility must be one of org, admins, private", 400);
  }
  if (body.language !== undefined && body.language !== "ar") return refusal("language must be ar, or left out", 400);
  if (body.language && !arabicEnabled()) return refusal(ARABIC_OFF, 409);
  const requestTitle = typeof body.title === "string" ? body.title.trim().slice(0, 300) : "";
  let requestDate: string | null = null;
  if (body.startedAt !== undefined) {
    requestDate = isoOrNull(body.startedAt);
    if (!requestDate) return refusal("startedAt must be an ISO date", 400);
    if (inFuture(requestDate)) return refusal("startedAt cannot be in the future", 400);
  }

  const attendees = await attendeesOf(body.attendees, ctx.email, ctx.orgId);
  if (!attendees) return refusal(`attendees must be a list of up to ${IMPORT_MAX_ATTENDEES} email addresses`, 400);

  const rejected: CreateImportsResponse["rejected"] = [];
  const candidates: Candidate[] = [];

  // Checked per upload against what this request has already claimed.
  let freeBytes: number | null = null;
  let claimed = 0;
  for (const item of items) {
    if (!item || typeof item !== "object") {
      rejected.push({ input: "", error: "That is not a recording." });
      continue;
    }
    if (item.kind === "upload") {
      const name = typeof item.name === "string" ? item.name.trim().slice(0, 255) : "";
      const size = item.sizeBytes;
      if (!name) {
        rejected.push({ input: "", error: "A file needs a name." });
        continue;
      }
      if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
        rejected.push({ input: name, error: "This file is empty." });
        continue;
      }
      if (size > IMPORT_MAX_BYTES) {
        rejected.push({ input: name, error: `This file is larger than ${sizeWords(IMPORT_MAX_BYTES)}, the most one import takes.` });
        continue;
      }
      freeBytes ??= await freeScratchBytes();
      if (claimed + size + 1024 ** 3 > freeBytes) {
        rejected.push({ input: name, error: NOT_ENOUGH_SPACE });
        continue;
      }
      claimed += size;
      const own = isoOrNull(item.lastModified);
      candidates.push({
        kind: item.recorded ? "recording" : "upload",
        name,
        sourceKey: uploadSourceKey(name, size, opts.uploadKeyExtra ?? item.lastModified),
        sizeBytes: size,
        ...(typeof item.mimeType === "string" && item.mimeType ? { mimeType: item.mimeType.slice(0, 120) } : {}),
        ...(own ? { startedAt: inFuture(own) ? new Date().toISOString() : own } : {}),
      });
    } else {
      rejected.push({ input: "", error: "That is not a recording." });
    }
  }

  // One recording once per request, however it was named.
  const seenKeys = new Set<string>();
  const unique = candidates.filter((c) => (seenKeys.has(c.sourceKey) ? false : (seenKeys.add(c.sourceKey), true)));

  const created: ImportSummary[] = [];
  const existing: ImportSummary[] = [];
  if (unique.length > 0) {
    const known = await existingImportsByKeys(ctx.userId, unique.map((c) => c.sourceKey));
    const single = unique.length === 1;
    const orgDefault = (await getOrgSettings(ctx.orgId)).defaultSharing;
    const visibility: MeetingVisibility | undefined = body.visibility;
    const now = new Date().toISOString();
    for (const c of unique) {
      const priorId = known.get(c.sourceKey);
      if (priorId) {
        const prior = await getMeetingById(priorId);
        if (prior?.import) {
          const revived = await reviveFailedUpload(prior, c, attendees, body.language);
          if (revived) created.push(toSummary(revived));
          else existing.push(toSummary(prior));
          continue;
        }
      }
      const id = newId("m");
      const title = (single && requestTitle) || titleFromFileName(c.name);
      // A title the person typed is theirs; a made-up one is renamed from the transcript (queue.ts).
      const placeholder = !(single && requestTitle) && isPlaceholderTitle(title);
      const meeting: Meeting = {
        id,
        orgId: ctx.orgId,
        createdBy: ctx.userId,
        visibility: visibility ?? orgDefault,
        visibilitySource: visibility ? "manual" : "auto",
        source: "import",
        title,
        platform: "unknown",
        // Never a join link: an imported meeting cannot be sent a bot.
        meetingUrl: "",
        botId: null,
        startedAt: (single && requestDate) || c.startedAt || now,
        durationSec: 0,
        status: "done",
        participants: [],
        ...(attendees.length > 0 ? { invitedAttendees: attendees } : {}),
        rawNotes: "",
        enhancedNotes: null,
        summary: null,
        transcript: [],
        import: {
          kind: c.kind,
          ...(placeholder ? { autoTitleFrom: title } : {}),
          state: "uploading",
          name: c.name,
          sourceKey: c.sourceKey,
          ...(c.mimeType ? { mimeType: c.mimeType } : {}),
          ...(c.sizeBytes !== undefined ? { sizeBytes: c.sizeBytes } : {}),
          receivedBytes: 0,
          ...(body.language ? { language: body.language } : {}),
          requestedAt: now,
          updatedAt: now,
        },
      };
      try {
        await upsertMeeting(meeting);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // A concurrent request imported it first.
        const raced = (await existingImportsByKeys(ctx.userId, [c.sourceKey])).get(c.sourceKey);
        const prior = raced ? await getMeetingById(raced) : null;
        if (prior?.import) existing.push(toSummary(prior));
        continue;
      }
      try {
        await ensureMeetingDir(id);
        await writeFile(uploadFilePath(id), "");
      } catch (err) {
        console.error(`[import] could not start an upload for meeting ${id}:`, err instanceof Error ? err.message : err);
        const failed = await failImport(meeting, NOT_ENOUGH_SPACE);
        created.push(toSummary(failed));
        continue;
      }
      await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "meeting.imported", subjectType: "meeting", subjectId: id });
      created.push(toSummary(meeting));
    }
    if (created.length > 0) publish(ctx.orgId, { topic: "meetings" });
  }
  return { created, existing, rejected };
}

async function failImport(m: Meeting, message: string): Promise<Meeting> {
  const failed: Meeting = { ...m, import: { ...m.import!, state: "failed", error: message, updatedAt: new Date().toISOString() } };
  await upsertMeeting(failed);
  return failed;
}

/**
 * The same file sent again after its upload failed would be refused as already imported, with nothing to
 * retry: start that upload over on the same meeting.
 */
async function reviveFailedUpload(prior: Meeting, c: Candidate, attendees: InvitedAttendee[], language?: "ar"): Promise<Meeting | null> {
  const imp = prior.import!;
  if (imp.state !== "failed" || !isUploadKind(imp.kind) || !c.sizeBytes) return null;
  if ((await exists(uploadFilePath(prior.id))) || (await exists(uploadFilePath(prior.id).replace("upload.bin", "audio.flac")))) return null;
  await ensureMeetingDir(prior.id);
  await writeFile(uploadFilePath(prior.id), "");
  const next: Meeting = {
    ...prior,
    // The people named now win over the earlier attempt's.
    ...(attendees.length > 0 ? { invitedAttendees: attendees } : {}),
    import: {
      ...imp,
      state: "uploading",
      receivedBytes: 0,
      sizeBytes: c.sizeBytes,
      attempts: 0,
      ...(language ? { language } : {}),
      updatedAt: new Date().toISOString(),
    },
  };
  delete next.import!.error;
  await upsertMeeting(next);
  publish(prior.orgId ?? "", { topic: "meeting", id: prior.id });
  return next;
}

export async function createImports(ctx: SessionCtx, req: Request): Promise<Response> {
  const refused = importsRefused();
  if (refused) return refused;
  let body: CreateImportsRequest;
  try {
    body = await req.json();
  } catch {
    return refusal("Invalid JSON body", 400);
  }
  const out = await createImportsCore(ctx, body ?? ({} as CreateImportsRequest));
  return out instanceof Response ? out : json(out);
}

// globalThis, so route bundles share one lock set.
const globalForChunks = globalThis as unknown as { __importChunkLocks?: Set<string> };
const chunkLocks = (): Set<string> => (globalForChunks.__importChunkLocks ??= new Set());

class ChunkTooLarge extends Error {}
class ChunkPastEnd extends Error {}

function conflict(message: string, receivedBytes: number): NextResponse {
  const body: UploadChunkConflict = { error: message, receivedBytes };
  return NextResponse.json(body, { status: 409 });
}

async function queueUploaded(m: Meeting): Promise<Meeting> {
  const next: Meeting = { ...m, import: { ...m.import!, state: "queued", updatedAt: new Date().toISOString() } };
  delete next.import!.error;
  await upsertMeeting(next);
  publish(m.orgId ?? "", { topic: "meeting", id: m.id });
  enqueueImport(m.id);
  return next;
}

export async function receiveImportChunk(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  const refused = importsRefused();
  if (refused) return refused;
  const m = await ownImport(ctx, id);
  if (!m) return refusal("Not found", 404);
  const imp = m.import!;
  if (imp.state !== "uploading" || !isUploadKind(imp.kind) || imp.sizeBytes === undefined) {
    return refusal("This import is not waiting for a file.", 409);
  }
  const offset = Number(new URL(req.url).searchParams.get("offset"));
  if (!Number.isInteger(offset) || offset < 0) return refusal("offset must be a byte position", 400);
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > IMPORT_CHUNK_BYTES) {
    return refusal(`A chunk is at most ${IMPORT_CHUNK_BYTES} bytes.`, 413);
  }
  if (!req.body) return refusal("The chunk has no body.", 400);

  const locks = chunkLocks();
  if (locks.has(id)) return conflict("Another chunk of this file is still arriving.", imp.receivedBytes ?? 0);
  locks.add(id);
  try {
    // Under the lock: the position that counts is the one on the row now.
    const fresh = await ownImport(ctx, id);
    if (!fresh) return refusal("Not found", 404);
    const received = fresh.import!.receivedBytes ?? 0;
    if (fresh.import!.state !== "uploading") return refusal("This import is not waiting for a file.", 409);
    if (offset !== received) {
      await req.body.cancel().catch(() => {});
      return conflict("That chunk does not start where the server's copy ends.", received);
    }
    const size = fresh.import!.sizeBytes!;
    if (Number.isFinite(declared) && offset + declared > size) {
      return refusal("That chunk goes past the end of the file.", 400);
    }

    const path = uploadFilePath(id);
    let handle;
    try {
      handle = await open(path, "r+");
    } catch {
      const failed = await failImport(fresh, "The upload was interrupted. Upload the file again.");
      publish(failed.orgId ?? "", { topic: "meeting", id });
      return refusal("The upload was interrupted. Upload the file again.", 410);
    }
    let written = 0;
    try {
      const reader = req.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (written + value.byteLength > IMPORT_CHUNK_BYTES) throw new ChunkTooLarge();
        if (offset + written + value.byteLength > size) throw new ChunkPastEnd();
        await handle.write(value, 0, value.byteLength, offset + written);
        written += value.byteLength;
      }
    } catch (err) {
      if (err instanceof ChunkTooLarge) return refusal(`A chunk is at most ${IMPORT_CHUNK_BYTES} bytes.`, 413);
      if (err instanceof ChunkPastEnd) return refusal("That chunk goes past the end of the file.", 400);
      // A dropped connection: nothing was counted, so the browser resumes from `receivedBytes`.
      console.warn(`[import] chunk for meeting ${id} did not finish:`, err instanceof Error ? err.message : err);
      return conflict("The chunk did not arrive. Send it again.", received);
    } finally {
      await handle.close().catch(() => {});
    }
    if (written === 0) return refusal("The chunk is empty.", 400);

    const now = await getMeetingById(id);
    if (!now?.import) return refusal("Not found", 404);
    const receivedBytes = received + written;
    let next: Meeting = { ...now, import: { ...now.import, receivedBytes, updatedAt: new Date().toISOString() } };
    if (receivedBytes >= size) {
      next = await queueUploaded(next);
    } else {
      await upsertMeeting(next);
    }
    const body: UploadChunkResponse = { receivedBytes, state: next.import!.state };
    return json(body);
  } finally {
    locks.delete(id);
  }
}

export async function retryImport(ctx: SessionCtx, id: string): Promise<Response> {
  const refused = importsRefused();
  if (refused) return refused;
  const m = await ownImport(ctx, id);
  if (!m) return refusal("Not found", 404);
  const imp = m.import!;
  if (imp.state !== "failed") return refusal("Only an import that failed can be run again.", 409);
  if (!isUploadKind(imp.kind)) return refusal(NO_LONGER_FETCHED, 409);
  const kept = (await exists(uploadFilePath(id))) || (await exists(uploadFilePath(id).replace("upload.bin", "audio.flac")));
  if (!kept) return refusal("Upload the file again.", 409);
  const next: Meeting = { ...m, import: { ...imp, state: "queued", attempts: 0, updatedAt: new Date().toISOString() } };
  delete next.import!.error;
  await upsertMeeting(next);
  publish(ctx.orgId, { topic: "meeting", id });
  enqueueImport(id);
  return json({ import: toSummary(next) });
}

export interface Base64ImportInput {
  fileBase64: string;
  fileName: string;
  mimeType?: string;
  title?: string;
  startedAt?: string;
  visibility?: MeetingVisibility;
  attendees?: string[];
  language?: "ar";
}

export async function importFromBase64(ctx: SessionCtx, input: Base64ImportInput): Promise<Response> {
  const refused = importsRefused();
  if (refused) return refused;
  const fileName = typeof input?.fileName === "string" ? input.fileName.trim() : "";
  if (!fileName) return refusal("fileName is required", 400);
  if (typeof input.fileBase64 !== "string" || input.fileBase64.length === 0) return refusal("fileBase64 is required", 400);
  // Length first: decoding is where the memory goes.
  if (Math.floor((input.fileBase64.length * 3) / 4) > IMPORT_BASE64_MAX_BYTES) {
    return refusal(`A file handed over as base64 is at most ${Math.round(IMPORT_BASE64_MAX_BYTES / 1024 / 1024)} MB.`, 413);
  }
  const bytes = Buffer.from(input.fileBase64, "base64");
  if (bytes.length === 0) return refusal("The file is empty.", 400);
  if (bytes.length > IMPORT_BASE64_MAX_BYTES) {
    return refusal(`A file handed over as base64 is at most ${Math.round(IMPORT_BASE64_MAX_BYTES / 1024 / 1024)} MB.`, 413);
  }
  // Content, not name and size, is what makes this the same recording.
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const out = await createImportsCore(
    ctx,
    {
      items: [{ kind: "upload", name: fileName, sizeBytes: bytes.length, ...(input.mimeType ? { mimeType: input.mimeType } : {}) }],
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}),
      ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
      ...(input.attendees !== undefined ? { attendees: input.attendees } : {}),
      ...(input.language !== undefined ? { language: input.language } : {}),
    },
    { uploadKeyExtra: `sha256-${digest}` },
  );
  if (out instanceof Response) return out;
  const fresh = out.created[0];
  if (fresh && fresh.state === "uploading") {
    const m = await getMeetingById(fresh.meetingId);
    if (m?.import) {
      try {
        await writeFile(uploadFilePath(m.id), bytes);
      } catch (err) {
        console.error(`[import] could not write the base64 upload for meeting ${m.id}:`, err instanceof Error ? err.message : err);
        const failed = await failImport(m, NOT_ENOUGH_SPACE);
        out.created[0] = toSummary(failed);
        return json(out);
      }
      const queued = await queueUploaded({ ...m, import: { ...m.import, receivedBytes: bytes.length } });
      out.created[0] = toSummary(queued);
    }
  }
  return json(out);
}
