import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { fileTypeFromBuffer } from "file-type";
import { evaluate, type Answers } from "@codefoxai/pampas-core";
import { db } from "@/lib/db/client";
import { deletionLedger, files, forms, formVersions, responses, uploadSessions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { RespondentSession } from "@/lib/db/schema";
import { hashToken } from "@/lib/responses/tokens";
import { draftRecipient, loadDraft, sessionMismatch } from "@/lib/responses/drafts";
import { enqueueJob } from "@/lib/jobs/service";
import { ObjectExistsError, assembleObject, deleteObject, getObject, objectExists, objectSize, putObject, readObjectHead } from "@/lib/storage";
import { heicSupported } from "@/lib/files/heic";
import { admitType, extensionOf, mimeMismatch, reencodePng, sanitizeFilename } from "./allowlist";
import { DEFAULT_MAX_FILE_BYTES, DRAFT_TOTAL_BYTES, FORM_DRAFTS_TOTAL_BYTES, INSTANCE_DRAFTS_TOTAL_BYTES, PART_BYTES, SESSION_TTL_MS, draftUploadBytes, unsubmittedUploadBytes } from "./quotas";

const ADMISSION_LOCK = sql`select pg_advisory_xact_lock(hashtext('pampas:upload-admission'))`;

/** HTTP status for every upload error code (spec §10/§12) — shared by the three routes. */
export const UPLOAD_STATUS: Record<string, number> = {
  draft_not_found: 404,
  already_submitted: 409,
  upload_too_early: 425,
  uploads_closed: 409,
  upload_field_invalid: 422,
  upload_type_mismatch: 415,
  upload_too_large: 413,
  too_many: 422,
  upload_quota: 413,
  upload_not_found: 404,
  upload_expired: 410,
  recipient_withdrawn: 410,
  upload_completed: 409,
  upload_part_out_of_order: 409,
  upload_part_size: 400,
  upload_incomplete: 400,
  respondent_session_expired: 401,
};

type Fail = { ok: false; code: string };

const partKey = (uploadId: string, n: number) => `uploads/${uploadId}/part-${n}`;

/** Sniffed image types that get a `file.process` job (thumbnail/EXIF work, Task 5). */
const IMAGE_MIMES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

/** Ruling 17: a signature field takes exactly one declared-PNG file of at most 256 KiB. */
const SIGNATURE_MAX_BYTES = 262_144;

export async function createUploadSession(
  input: { resumeToken: string; fieldId: string; name: string; declaredMime: string; size: number },
  now: Date = new Date(),
  session: RespondentSession | null = null,
): Promise<{ ok: true; uploadId: string; partSize: number; expiresAt: string } | Fail> {
  // Ordered admission checks — first failure wins (spec §10, §12).
  const d = await loadDraft(input.resumeToken);
  if (!d) return { ok: false, code: "draft_not_found" };
  // §9: an otp recipient's draft takes uploads only with its own live session.
  const rcp = await draftRecipient(d.response.recipientId);
  if (rcp?.deletedAt) return { ok: false, code: "recipient_withdrawn" };
  if (sessionMismatch(rcp, session)) return { ok: false, code: "respondent_session_expired" };
  if (d.response.status !== "draft") return { ok: false, code: "already_submitted" };
  if (now.getTime() - d.response.startedAt.getTime() < 3000) return { ok: false, code: "upload_too_early" };
  if (d.version.uploadsClosedAt !== null) return { ok: false, code: "uploads_closed" };

  const def = d.version.definition;
  const field = def.fields.find((f) => f.id === input.fieldId);
  // Ruling 17: file_upload and signature are the two admitting types.
  if (!field || (field.type !== "file_upload" && field.type !== "signature")) return { ok: false, code: "upload_field_invalid" };
  // The PINNED definition decides visibility — a logic-hidden field takes no uploads.
  const draftAnswers = (d.response.meta as { draftAnswers?: Answers }).draftAnswers ?? {};
  const visible = evaluate(def, draftAnswers, { now: now.toISOString().slice(0, 10), currentPageId: field.pageId, hidden: d.response.hidden }).visible;
  if (!visible.has(field.id)) return { ok: false, code: "upload_field_invalid" };

  // Ruling 1: refuse HEIC at admission when this deployment's sharp can't decode it.
  const mime = input.declaredMime.trim().toLowerCase();
  const ext = extensionOf(input.name);
  if ((mime === "image/heic" || mime === "image/heif" || ext === "heic" || ext === "heif") && !(await heicSupported())) {
    return { ok: false, code: "upload_type_mismatch" };
  }
  // Ruling 17: signatures admit only a declared PNG — everything else is a mismatch.
  if (field.type === "signature" && mime !== "image/png") return { ok: false, code: "upload_type_mismatch" };
  const admitted = admitType(input.name, input.declaredMime, field.validation.accept);
  if (!admitted.ok) return admitted;

  const maxBytes = field.type === "signature" ? SIGNATURE_MAX_BYTES : field.validation.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  if (!(input.size > 0 && input.size <= maxBytes)) return { ok: false, code: "upload_too_large" };

  // Per-field count. file_upload counts completed unpurged files + live
  // sessions against maxFiles; a signature field caps at ONE but counts only
  // LIVE sessions — a completed signature is REPLACEABLE (a cleared pad must
  // be able to re-sign within the draft), and the replacing session's
  // complete purges the superseded file.
  // The counts, the quotas and the insert run under one instance-wide lock, so
  // parallel admissions are checked one after another: without it twenty
  // simultaneous 10 MB requests all read 0 bytes used and all get in.
  const id = newId("ups");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  const refused = await db.transaction(async (tx) => {
    await tx.execute(ADMISSION_LOCK);
    const [sc] = await tx.select({ n: sql<number>`count(*)::int` }).from(uploadSessions)
      .where(and(eq(uploadSessions.responseId, d.response.id), eq(uploadSessions.fieldId, field.id), isNull(uploadSessions.completedAt), gt(uploadSessions.expiresAt, sql`now()`)));
    if (field.type === "signature") {
      if (sc.n >= 1) return "too_many" as const;
    } else {
      const [fc] = await tx.select({ n: sql<number>`count(*)::int` }).from(files)
        .where(and(eq(files.responseId, d.response.id), eq(files.fieldId, field.id), isNull(files.purgedAt)));
      if (fc.n + sc.n >= (field.validation.maxFiles ?? 10)) return "too_many" as const;
    }

    // The draft's own quota counts its open sessions' declared sizes, so its
    // parallel sessions can't bypass it. The form and instance quotas count
    // only bytes received (acceptPart holds them per part), so sessions that
    // send nothing can't fill them and lock other respondents out.
    if (
      (await draftUploadBytes(tx, d.response.id)) + input.size > DRAFT_TOTAL_BYTES ||
      (await unsubmittedUploadBytes(tx, d.form.id)) + input.size > FORM_DRAFTS_TOTAL_BYTES ||
      (await unsubmittedUploadBytes(tx)) + input.size > INSTANCE_DRAFTS_TOTAL_BYTES
    ) {
      // §10: a quota breach trips the form's captcha slot in the same flow.
      await tx.update(forms).set({ captchaTrippedAt: now }).where(eq(forms.id, d.form.id));
      return "upload_quota" as const;
    }

    await tx.insert(uploadSessions).values({
      id, responseId: d.response.id, fieldId: field.id, name: sanitizeFilename(input.name),
      declaredMime: input.declaredMime, declaredSize: input.size, expiresAt,
    });
    return null;
  });
  if (refused) return { ok: false, code: refused };
  return { ok: true, uploadId: id, partSize: PART_BYTES, expiresAt: expiresAt.toISOString() };
}

async function loadUpload(uploadId: string) {
  const [row] = await db.select({ session: uploadSessions, response: responses })
    .from(uploadSessions)
    .innerJoin(responses, eq(uploadSessions.responseId, responses.id))
    .where(eq(uploadSessions.id, uploadId))
    .limit(1);
  return row ?? null;
}

/**
 * The respondent removes one upload from THEIR OWN unsubmitted draft. `id` is
 * an upload session id (live or completed) or the file id complete returned.
 * Authorised exactly as parts/complete are: the draft's resume token (a wrong
 * token and an unknown id are one answer, so another draft's file looks like
 * none) plus the otp session check; a submitted response refuses. The session
 * row and the file row go in one transaction (the file with a ledger row, as
 * submit's unreferenced purge does), so neither counts against maxFiles or the
 * quotas again; the bytes follow after commit through deleteObject.
 */
export async function deleteUpload(id: string, resumeToken: string, session: RespondentSession | null = null): Promise<{ ok: true } | Fail> {
  let response: typeof responses.$inferSelect;
  let sessionId: string;
  if (id.startsWith("fil_")) {
    const [row] = await db.select({ response: responses, storageKey: files.storageKey }).from(files)
      .innerJoin(responses, eq(files.responseId, responses.id)).where(eq(files.id, id)).limit(1);
    if (!row || row.response.resumeTokenHash !== hashToken(resumeToken)) return { ok: false, code: "upload_not_found" };
    response = row.response;
    sessionId = row.storageKey.split("/").pop() ?? "";
  } else {
    const row = await loadUpload(id);
    if (!row || row.response.resumeTokenHash !== hashToken(resumeToken)) return { ok: false, code: "upload_not_found" };
    response = row.response;
    sessionId = id;
  }
  if (sessionMismatch(await draftRecipient(response.recipientId), session)) return { ok: false, code: "respondent_session_expired" };
  if (response.status !== "draft") return { ok: false, code: "already_submitted" };

  const destKey = `files/${response.id}/${sessionId}`;
  const keys = await db.transaction(async (tx) => {
    await tx.execute(ADMISSION_LOCK); // the counts this frees are read under the same lock
    // A submit landing between the read above and here must not lose its file.
    const [live] = await tx.select({ status: responses.status }).from(responses).where(eq(responses.id, response.id)).for("update");
    if (live?.status !== "draft") return null;
    const [sess] = await tx.delete(uploadSessions)
      .where(and(eq(uploadSessions.id, sessionId), eq(uploadSessions.responseId, response.id)))
      .returning({ nextPart: uploadSessions.nextPart });
    const gone = await tx.delete(files)
      .where(and(eq(files.responseId, response.id), eq(files.storageKey, destKey)))
      .returning({ id: files.id, storageKey: files.storageKey });
    if (gone.length) {
      await tx.insert(deletionLedger).values(gone.map((f) => ({ id: newId("led"), kind: "file", targetId: f.id, formId: response.formId, reason: "unreferenced", storageKeys: [f.storageKey] })));
    }
    return [...Array.from({ length: sess?.nextPart ?? 0 }, (_, i) => partKey(sessionId, i)), ...(gone.length ? [destKey] : [])];
  });
  if (keys === null) return { ok: false, code: "already_submitted" };
  await Promise.all(keys.map((k) => deleteObject(k).catch(() => {})));
  return { ok: true };
}

/** The session's form allowedOrigins for the routes' origin checks ([] when unknown). An id may also be a file id (the delete route takes both). */
export async function uploadOrigins(uploadId: string): Promise<string[]> {
  if (uploadId.startsWith("fil_")) {
    const [f] = await db.select({ allowed: forms.allowedOrigins })
      .from(files)
      .innerJoin(responses, eq(files.responseId, responses.id))
      .innerJoin(forms, eq(responses.formId, forms.id))
      .where(eq(files.id, uploadId))
      .limit(1);
    return f?.allowed ?? [];
  }
  const [row] = await db.select({ allowed: forms.allowedOrigins })
    .from(uploadSessions)
    .innerJoin(responses, eq(uploadSessions.responseId, responses.id))
    .innerJoin(forms, eq(responses.formId, forms.id))
    .where(eq(uploadSessions.id, uploadId))
    .limit(1);
  return row?.allowed ?? [];
}

export async function acceptPart(
  uploadId: string, resumeToken: string, partIndex: number, bytes: Buffer, now: Date = new Date(), session: RespondentSession | null = null,
): Promise<{ ok: true; received: number; nextPart: number } | Fail> {
  const row = await loadUpload(uploadId);
  // No-oracle: wrong token and unknown id are the same answer.
  if (!row || row.response.resumeTokenHash !== hashToken(resumeToken)) return { ok: false, code: "upload_not_found" };
  // §9: an otp recipient's draft takes uploads only with its own live session.
  const rcp = await draftRecipient(row.response.recipientId);
  if (rcp?.deletedAt) return { ok: false, code: "recipient_withdrawn" };
  if (sessionMismatch(rcp, session)) return { ok: false, code: "respondent_session_expired" };
  if (row.response.status !== "draft") return { ok: false, code: "already_submitted" };
  const s = row.session;
  if (s.completedAt !== null) return { ok: false, code: "upload_completed" };
  if (s.expiresAt.getTime() <= now.getTime()) return { ok: false, code: "upload_expired" };
  if (partIndex < s.nextPart) return { ok: true, received: s.receivedBytes, nextPart: s.nextPart }; // acknowledged retry changes nothing
  if (partIndex > s.nextPart) return { ok: false, code: "upload_part_out_of_order" };
  const len = bytes.length;
  if (len > PART_BYTES) return { ok: false, code: "upload_part_size" };
  if (s.receivedBytes + len > s.declaredSize) return { ok: false, code: "upload_too_large" };
  if (s.receivedBytes + len < s.declaredSize && len !== PART_BYTES) return { ok: false, code: "upload_part_size" }; // non-final parts are exactly PART_BYTES

  try {
    await putObject(partKey(uploadId, partIndex), bytes);
  } catch (err) {
    if (!(err instanceof ObjectExistsError)) throw err;
    // a previous attempt wrote the bytes but died before counting — count them now
  }
  // The form and instance quotas count received bytes, so each part is checked
  // against them under the admission lock before it is counted. A refused part
  // stays uncounted at index next_part, where the session sweep reclaims it.
  const updated = await db.transaction(async (tx) => {
    await tx.execute(ADMISSION_LOCK);
    if (
      (await unsubmittedUploadBytes(tx, row.response.formId)) + len > FORM_DRAFTS_TOTAL_BYTES ||
      (await unsubmittedUploadBytes(tx)) + len > INSTANCE_DRAFTS_TOTAL_BYTES
    ) {
      // §10: a quota breach trips the form's captcha slot, as at admission.
      await tx.update(forms).set({ captchaTrippedAt: now }).where(eq(forms.id, row.response.formId));
      return null;
    }
    return tx.update(uploadSessions)
      .set({ receivedBytes: sql`${uploadSessions.receivedBytes} + ${len}`, nextPart: sql`${uploadSessions.nextPart} + 1` })
      .where(and(eq(uploadSessions.id, uploadId), eq(uploadSessions.nextPart, partIndex))) // optimistic
      .returning({ receivedBytes: uploadSessions.receivedBytes, nextPart: uploadSessions.nextPart });
  });
  if (updated === null) return { ok: false, code: "upload_quota" };
  if (updated.length === 0) {
    // lost the optimistic race — re-read and give the idempotent/ordering answer
    const again = await loadUpload(uploadId);
    if (!again) return { ok: false, code: "upload_not_found" };
    if (partIndex < again.session.nextPart) return { ok: true, received: again.session.receivedBytes, nextPart: again.session.nextPart };
    return { ok: false, code: "upload_part_out_of_order" };
  }
  return { ok: true, received: updated[0].receivedBytes, nextPart: updated[0].nextPart };
}

export async function completeUpload(uploadId: string, resumeToken: string, session: RespondentSession | null = null): Promise<{ ok: true; fileId: string; name: string; size: number } | Fail> {
  const row = await loadUpload(uploadId);
  if (!row || row.response.resumeTokenHash !== hashToken(resumeToken)) return { ok: false, code: "upload_not_found" };
  // §9: an otp recipient's draft takes uploads only with its own live session.
  const rcp = await draftRecipient(row.response.recipientId);
  if (rcp?.deletedAt) return { ok: false, code: "recipient_withdrawn" };
  if (sessionMismatch(rcp, session)) return { ok: false, code: "respondent_session_expired" };
  // A complete landing after submit would insert a ghost file row no surface
  // references and no sweep ever purges (retention stamping and the
  // unreferenced-file purge both ran at submit) — refuse; the hourly session
  // sweep reclaims the session and its bytes once it expires.
  if (row.response.status !== "draft") return { ok: false, code: "already_submitted" };
  const s = row.session;
  // Past expiry the sweep may already be reclaiming this session's parts and
  // dest object — a file row now would point at vanishing bytes. Completed
  // sessions are the sweep's complement, so their retries stay idempotent.
  if (s.completedAt === null && s.expiresAt.getTime() <= Date.now()) return { ok: false, code: "upload_expired" };
  if (s.receivedBytes !== s.declaredSize) return { ok: false, code: "upload_incomplete" };

  // Ruling 17: the pinned definition decides whether this session's field is a
  // signature — those are stored ONLY as a sharp re-encode of the raw PNG.
  const [ver] = await db.select({ definition: formVersions.definition }).from(formVersions)
    .where(eq(formVersions.id, row.response.versionId)).limit(1);
  const isSignature = ver?.definition.fields.find((f) => f.id === s.fieldId)?.type === "signature";

  // Idempotent by construction: the assembled key embeds only opaque ids, and a
  // retry's assembly finds it already there (skip or ObjectExistsError — same meaning).
  const destKey = `files/${s.responseId}/${s.id}`;
  const partKeys = Array.from({ length: s.nextPart }, (_, i) => partKey(s.id, i));
  if (!(await objectExists(destKey))) {
    if (isSignature) {
      // Sniff the raw bytes (≤ 256 KiB by admission) BEFORE decoding, then decode
      // deliberately: content that is not a PNG — or wears the PNG magic over bytes
      // sharp cannot decode — gets the same destroy + mismatch answer, never a 500
      // on the public complete route.
      const raw = Buffer.concat(await Promise.all(partKeys.map((k) => getObject(k))));
      let png: Buffer | null = null;
      if (((await fileTypeFromBuffer(raw))?.mime ?? null) === "image/png") {
        try {
          png = await reencodePng(raw);
        } catch { /* magic-valid but undecodable — hostile content, destroyed below */ }
      }
      if (png === null) {
        for (const k of partKeys) await deleteObject(k);
        await db.delete(uploadSessions).where(eq(uploadSessions.id, s.id));
        return { ok: false, code: "upload_type_mismatch" };
      }
      try {
        await putObject(destKey, png);
      } catch (err) {
        if (!(err instanceof ObjectExistsError)) throw err; // a racing complete stored it first
      }
    } else {
      try {
        await assembleObject(partKeys, destKey);
      } catch (err) {
        if (!(err instanceof ObjectExistsError)) throw err; // already assembled by a racing complete
      }
    }
  }

  const sniffed = (await fileTypeFromBuffer(await readObjectHead(destKey, 4100)))?.mime ?? null;
  if (mimeMismatch(s.declaredMime, sniffed)) {
    // content contradicts the declaration: destroy the evidence-free way — objects, then session
    await deleteObject(destKey);
    for (const k of partKeys) await deleteObject(k);
    await db.delete(uploadSessions).where(eq(uploadSessions.id, s.id));
    return { ok: false, code: "upload_type_mismatch" };
  }

  // The re-encode changed the byte length, and files.size becomes the served
  // content-length — a signature row records the STORED object's size.
  const storedSize = isSignature ? (await objectSize(destKey)) ?? s.declaredSize : s.declaredSize;

  let fileId = "";
  let supersededKeys: string[] = [];
  const refusal = await db.transaction(async (tx) => {
    // Lock the response row and look again, as the discard path does: a submit that committed since the check at
    // the top has already purged unreferenced files and stamped retention, so a row written now would be a ghost
    // nothing references and no sweep purges.
    const [live] = await tx.select({ status: responses.status }).from(responses).where(eq(responses.id, s.responseId)).for("update");
    if (live?.status !== "draft") {
      const [held] = await tx.select({ id: files.id }).from(files).where(eq(files.storageKey, destKey)).limit(1);
      return held ? "referenced" : "orphan";
    }
    await tx.insert(files).values({
      id: newId("fil"), responseId: s.responseId, fieldId: s.fieldId, storageKey: destKey,
      name: s.name, size: storedSize, declaredMime: s.declaredMime, sniffedMime: sniffed,
      scanStatus: "skipped", retentionAt: null,
    }).onConflictDoNothing({ target: files.storageKey });
    // the winning insert's id is what every retry returns
    const [f] = await tx.select({ id: files.id }).from(files).where(eq(files.storageKey, destKey)).limit(1);
    fileId = f.id;
    if (isSignature) {
      // Replace semantics: this signature supersedes any earlier one on the
      // field (the pad was cleared and re-signed — admission let the new
      // session through for exactly this moment). Purge the old rows here;
      // their objects go after commit, best-effort, like the parts below.
      const superseded = await tx.update(files).set({ purgedAt: new Date() })
        .where(and(eq(files.responseId, s.responseId), eq(files.fieldId, s.fieldId), ne(files.id, fileId), isNull(files.purgedAt)))
        .returning({ storageKey: files.storageKey });
      supersededKeys = superseded.map((r) => r.storageKey);
    }
    await tx.update(uploadSessions).set({ completedAt: new Date() })
      .where(and(eq(uploadSessions.id, s.id), isNull(uploadSessions.completedAt)));
    if (sniffed !== null && IMAGE_MIMES.has(sniffed)) {
      await enqueueJob(tx, "file.process", { fileId }, { idempotencyKey: `file.process:${fileId}`, maxAttempts: 3 });
    }
    return null;
  });
  if (refusal !== null) {
    // The assembled object belongs to nothing: remove it. When a file row already points at it (an earlier complete
    // committed), those bytes are referenced and stay.
    if (refusal === "orphan") await deleteObject(destKey).catch(() => {});
    return { ok: false, code: "already_submitted" };
  }
  // post-commit, best-effort: parts are redundant once the assembled object
  // exists, and a superseded signature's object serves nothing once its row
  // is purged
  for (const k of [...partKeys, ...supersededKeys]) await deleteObject(k).catch(() => {});
  return { ok: true, fileId, name: s.name, size: storedSize };
}
