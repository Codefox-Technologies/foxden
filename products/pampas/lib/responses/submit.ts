import { and, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { evaluate, isEmpty, validateAnswers, validateField, resolvePiping, LIMITS, type Answers, type AnswerIssue, type Field } from "@codefoxai/pampas-core";
import { db } from "@/lib/db/client";
import { answers as answersTable, deletionLedger, files, forms, responses, type FormSettings, type RespondentSession } from "@/lib/db/schema";
import { advanceRecipientStatus } from "@/lib/recipients/service";
import { newId } from "@/lib/ids";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
import { writeAudit } from "@/lib/audit/write";
import { deleteObject } from "@/lib/storage";
import { spamSignals, DEFAULT_MIN_FILL_SECONDS } from "@/lib/anti-spam/signals";
import { CAPTCHA_TRIP_MS, SOFT_SUBMITS_PER_HOUR, captchaRequired, verifyCaptchaToken } from "@/lib/anti-spam/captcha";
import { withBookingRef } from "@/lib/destinations/booking";
import { enqueueResponseDeliveries } from "@/lib/destinations/enqueue";
import { notifyForm } from "@/lib/notifications/service";
import { announceResponse } from "@/lib/suite-events/responses";
import { submittedResponseCount } from "@/lib/forms/closing";
import { answerText } from "./answer-text";
import { guardedPatternRunner } from "./pattern-guard";
import { bumpResponsesRevision } from "./revision";
import { deriveRightsToken, hashToken, rightsUrlFor } from "./tokens";
import { growthMetaOf, withoutFields } from "@/lib/growth/context";
import { draftRecipient, loadDraft, metaWith, sessionMismatch, stripDraft, isPlainObject } from "./drafts";

type ThankYou = { title?: string; message?: string; redirectUrl?: string };
/** The only shape ever persisted in `meta.submitOutcome` — no token, no
 * responseId (it's the row); the rights token is re-derived on read. */
type StoredSubmitOutcome = { thankYou: ThankYou };

type SubmitOutcome =
  | { ok: true; responseId: string; rightsToken: string; rightsUrl: string; thankYou: ThankYou; alreadySubmitted: boolean }
  | { ok: false; code: string; issues?: AnswerIssue[] };

type SubmitArgs = [resumeToken: string, body: { answers: Answers; hp?: unknown; captchaToken?: unknown }, ctx: { nowDate: string }, session?: RespondentSession | null];

/** Submit, and where the form ends on picking a time, the booking link knows who answered. Never kept with the outcome. */
export async function submitDraft(...args: SubmitArgs): Promise<SubmitOutcome> {
  const outcome = await submitOnce(...args);
  if (!outcome.ok || !outcome.thankYou.redirectUrl) return outcome;
  return { ...outcome, thankYou: { ...outcome.thankYou, redirectUrl: await withBookingRef(outcome.thankYou.redirectUrl, outcome.responseId) } };
}

async function submitOnce(...[resumeToken, body, ctx, session = null]: SubmitArgs): Promise<SubmitOutcome> {
  if (!isPlainObject(body.answers)) return { ok: false, code: "invalid_body" };
  if (JSON.stringify(body.answers).length > LIMITS.answerPayloadBytes) return { ok: false, code: "answers_too_large" };
  const d = await loadDraft(resumeToken);
  if (!d) return { ok: false, code: "draft_not_found" };
  // §9 belt-and-braces (the route already answered 401): an otp recipient's
  // draft submits only with its OWN live session.
  const recipient = await draftRecipient(d.response.recipientId);
  if (recipient?.deletedAt && d.response.status === "draft") return { ok: false, code: "recipient_withdrawn" };
  if (sessionMismatch(recipient, session)) return { ok: false, code: "respondent_session_expired" };
  let def = d.version.definition;
  // Growth's context, as it was verified when the draft was made (never what this request says): the questions Growth
  // already had answers to are neither required nor kept, and an answer sent to one anyway is dropped, not refused.
  const skipped = growthMetaOf(d.response.meta)?.fields ?? [];
  def = withoutFields(def, skipped);
  if (d.response.status !== "draft") {
    // idempotent repeat (spec §6): re-derive the rights token the submit
    // returned (only `thankYou` is ever persisted in meta.submitOutcome). Once
    // an edit has rotated it (or the response is deleted) the repeat hands out
    // nothing: a resume link must never mint the link an edit replaced it with.
    const stored = (d.response.meta as { submitOutcome?: StoredSubmitOutcome }).submitOutcome;
    if (stored && d.response.rightsRotation === 0 && d.response.deletedAt === null) {
      const t = deriveRightsToken(d.response.id, d.response.rightsRotation);
      return { ok: true, responseId: d.response.id, rightsToken: t, rightsUrl: rightsUrlFor(t), thankYou: stored.thankYou, alreadySubmitted: true };
    }
    return { ok: false, code: "already_submitted" };
  }
  if (d.version.withdrawnAt) return { ok: false, code: "version_withdrawn" };
  for (const id of skipped) delete body.answers[id];
  const lastPage = def.pages[def.pages.length - 1].id;
  const r = evaluate(def, body.answers, { now: ctx.nowDate, currentPageId: lastPage, hidden: d.response.hidden });
  const issues = validateAnswers(def, body.answers, r, guardedPatternRunner(d.form.id));
  if (issues.length) return { ok: false, code: issues[0].code, issues };

  // File-answer integrity (§13, ruling 6: filter, never reject): a visible
  // file_upload answer may only reference this response's own unpurged files
  // on that same field — anything else (dangling, purged, foreign response,
  // other field, duplicate) is silently dropped; first occurrence wins. The
  // FILTERED arrays are what the thank-you piping and answerText see and
  // what persists below.
  const fileFields = def.fields.filter((f) => f.type === "file_upload" && r.visible.has(f.id) && Array.isArray(body.answers[f.id]));
  // Ruling 17 completion: a signature answer's { fileId } references its uploaded PNG
  // exactly like a file_upload array references its files — collect it (ownership-checked
  // through the same owned map, so a foreign id never stamps another response's file) so
  // the unreferenced purge spares it and retention stamps it. The answer value itself is
  // NOT rewritten — no other purge/retention semantics change.
  const signatureFields = def.fields.filter((f) => f.type === "signature" && r.visible.has(f.id) && typeof body.answers[f.id] === "object" && body.answers[f.id] !== null);
  const referencedFileIds: string[] = [];
  if (fileFields.length || signatureFields.length) {
    const owned = await db.select({ id: files.id, fieldId: files.fieldId }).from(files)
      .where(and(eq(files.responseId, d.response.id), isNull(files.purgedAt)));
    const ownedByField = new Map<string, Set<string>>();
    for (const o of owned) {
      let set = ownedByField.get(o.fieldId);
      if (!set) ownedByField.set(o.fieldId, (set = new Set()));
      set.add(o.id);
    }
    const fileIssues: AnswerIssue[] = [];
    for (const f of fileFields) {
      const seen = new Set<string>();
      const filtered = (body.answers[f.id] as unknown[]).filter((x): x is string => {
        if (typeof x !== "string" || seen.has(x) || ownedByField.get(f.id)?.has(x) !== true) return false;
        seen.add(x);
        return true;
      });
      body.answers[f.id] = filtered;
      referencedFileIds.push(...filtered);
      // exactly validateAnswers' checks, re-run on the filtered value
      const code = validateField(f, filtered) ?? (r.required.has(f.id) && isEmpty(filtered) ? ("required_missing" as const) : null);
      if (code) fileIssues.push({ fieldId: f.id, code });
    }
    // A signature is its uploaded PNG: one whose fileId is not this response's own
    // unpurged file on that field is no signature (filtered like a file id above),
    // so a required one is missing rather than "signed" with nothing behind it.
    for (const f of signatureFields) {
      const fileId = (body.answers[f.id] as { fileId?: unknown }).fileId;
      if (typeof fileId === "string" && ownedByField.get(f.id)?.has(fileId) === true) { referencedFileIds.push(fileId); continue; }
      delete body.answers[f.id];
      if (r.required.has(f.id)) fileIssues.push({ fieldId: f.id, code: "required_missing" });
    }
    if (fileIssues.length) return { ok: false, code: fileIssues[0].code, issues: fileIssues };
  }

  const fieldsById = new Map(def.fields.map((f) => [f.id, f]));
  const fieldsByKey = new Map(def.fields.map((f) => [f.key, f]));
  const scope = { answers: body.answers, fieldsByKey, variables: r.variables, hidden: d.response.hidden };
  const ty = def.screens.thankYou;
  const thankYou: ThankYou = { title: ty.title ? resolvePiping(ty.title, scope) : undefined, message: ty.message ? resolvePiping(ty.message, scope) : undefined, redirectUrl: ty.redirectUrl ? withParams(ty.redirectUrl, ty.redirectParams ?? {}, body.answers, fieldsByKey) : undefined };
  const responseId = d.response.id;
  const rightsToken = deriveRightsToken(responseId, d.response.rightsRotation);
  const hash = hashToken(rightsToken);
  const submittedAt = new Date();
  const outcome: SubmitOutcome = { ok: true, responseId, rightsToken, rightsUrl: rightsUrlFor(rightsToken), thankYou, alreadySubmitted: false };

  // Spam signals (spec §9): NEVER hard-reject — mark the row and withhold
  // deliveries; the respondent-facing outcome stays byte-identical. Test-mode
  // drafts skip the signals entirely (a 2-second operator preview must not be
  // withheld — preview-as-respondent promises destinations fire).
  const emailAnswers = Object.entries(body.answers)
    .filter(([id]) => r.visible.has(id) && fieldsById.get(id)?.type === "email")
    .map(([, v]) => v)
    .filter((v): v is string => typeof v === "string");
  const reasons = d.response.testMode ? [] : spamSignals({
    hp: typeof body.hp === "string" ? body.hp.slice(0, 500) : undefined,
    startedAt: d.response.startedAt,
    submittedAt,
    minFillSeconds: (d.form.settings as FormSettings | null)?.antiSpam?.minFillSeconds ?? DEFAULT_MIN_FILL_SECONDS,
    emailAnswers,
  });

  // Captcha (§9): the one sanctioned wall. Checked before the transaction and
  // with zero state change on failure — the draft stays resumable. Test mode
  // skips it inside captchaRequired, exactly as the signals above are skipped.
  if (
    (await captchaRequired(d.form, { signalsFired: reasons.length > 0, testMode: d.response.testMode })) &&
    !(await verifyCaptchaToken(typeof body.captchaToken === "string" ? body.captchaToken : undefined))
  ) return { ok: false, code: "captcha_required" };

  const purgeKeys: string[] = [];
  let raceLost = false;
  await db.transaction(async (tx) => {
    const updated = await tx.update(responses).set({
      status: "submitted", submittedAt, updatedAt: submittedAt, rightsTokenHash: hash, currentPage: lastPage,
      suspectedSpam: reasons.length > 0, spamReasons: reasons,
      // §9: verifiedEmail/verifiedAt are written AT SUBMIT from the live
      // session — never at code entry, and only for otp recipients.
      ...(recipient?.authMode === "otp" && session !== null ? { verifiedEmail: session.verifiedEmail, verifiedAt: submittedAt } : {}),
      meta: metaWith(stripDraft(d.response.meta), { submittedAt: submittedAt.toISOString(), durationMs: submittedAt.getTime() - d.response.startedAt.getTime(), submitOutcome: { thankYou } as StoredSubmitOutcome }),
    }).where(and(eq(responses.id, responseId), eq(responses.status, "draft"))).returning({ id: responses.id });
    if (updated.length === 0) throw new RaceLost();
    // §6: both auth modes flip the recipient inside the submit transaction.
    if (recipient !== null) await advanceRecipientStatus(tx, recipient.id, "submitted", submittedAt);
    const rows = Object.entries(body.answers).filter(([id]) => r.visible.has(id) && fieldsById.has(id)).map(([fieldId, value]) => {
      const f = fieldsById.get(fieldId)!;
      return { id: newId("ans"), responseId, formId: d.form.id, versionId: d.version.id, fieldId, fieldKey: f.key, value: value as never, text: answerText(f, value) };
    });
    if (rows.length) await tx.insert(answersTable).values(rows);
    // §13: stamp retention on the files this submit references — fileDays
    // falls back to responseDays; null/absent means keep (retention_at stays NULL).
    const retention = (d.form.settings as FormSettings | null)?.retention;
    const fileDays = retention?.fileDays ?? retention?.responseDays;
    if (fileDays != null && referencedFileIds.length)
      await tx.update(files).set({ retentionAt: new Date(submittedAt.getTime() + fileDays * 86_400_000) }).where(inArray(files.id, referencedFileIds));
    // Unreferenced purge: this response's unpurged rows that no filtered answer
    // references — one ledger row per file inside the tx; the bytes go after commit.
    const orphans = await tx.select({ id: files.id, storageKey: files.storageKey }).from(files)
      .where(and(eq(files.responseId, responseId), isNull(files.purgedAt), ...(referencedFileIds.length ? [notInArray(files.id, referencedFileIds)] : [])));
    if (orphans.length) {
      await tx.insert(deletionLedger).values(orphans.map((o) => ({ id: newId("led"), kind: "file", targetId: o.id, formId: d.form.id, reason: "unreferenced", storageKeys: [o.storageKey] })));
      await tx.delete(files).where(inArray(files.id, orphans.map((o) => o.id)));
      purgeKeys.push(...orphans.map((o) => o.storageKey));
    }
    // `verified` mirrors the verifiedEmail write above — §8's auto-reply gate.
    if (reasons.length === 0) await enqueueResponseDeliveries(tx, d.form.id, responseId, "response.submitted", { verified: recipient?.authMode === "otp" && session !== null });
    // The suite hears of it too (lib/suite-events/responses.ts): a held response waits for its accept, a test is never told.
    await announceResponse(tx, responseId);
    // Activity: ids and flags only, never an answer. A race loser threw above, so a submission is recorded once.
    await writeAudit(tx, {
      actor: { type: "respondent" },
      action: "response.submit",
      targetType: "response",
      targetId: responseId,
      meta: { formId: d.form.id, ...(reasons.length > 0 ? { suspectedSpam: true } : {}), ...(d.response.testMode ? { testMode: true } : {}) },
    });
    await bumpResponsesRevision(tx, [d.response.formId]);
  }).catch((e) => { if (e instanceof RaceLost) { raceLost = true; return; } throw e; });

  if (!raceLost) {
    // The commit is durable; the orphaned bytes go best-effort — a failure
    // leaves only unreachable objects whose keys the ledger rows record.
    await Promise.all(purgeKeys.map((k) => deleteObject(k).catch(() => {})));
    // The bell (lib/notifications): spam is its own news, an invited person
    // finishing is theirs, anything else is a new response. A test-mode
    // preview is the operator's own, so it tells nobody.
    if (!d.response.testMode) {
      await notifyForm(db, {
        event: reasons.length > 0 ? "response.spam" : recipient !== null ? "recipient.completed" : "response.submitted",
        formId: d.form.id,
        responseId,
      });
      // The submit that fills the form is news of its own: it takes no more.
      // ponytail: exact match, so two submits racing past the limit tell nobody; the cap check before submit keeps that rare.
      const limit = def.settings.closing.responseLimit;
      if (limit != null && (await submittedResponseCount(d.form.id)) === limit) await notifyForm(db, { event: "form.full", formId: d.form.id });
    }
    // §9 e: soft ceiling: the 101st submit in an hour trips the captcha slot,
    // writes the owner-notice audit and rings the bell; never a blanket 429,
    // and a still-fresh trip is never re-stamped.
    const soft = rateLimitInfo("form_soft", d.form.id, { max: SOFT_SUBMITS_PER_HOUR, windowMs: 3_600_000 });
    if (!soft.ok && (d.form.captchaTrippedAt === null || Date.now() - d.form.captchaTrippedAt.getTime() >= CAPTCHA_TRIP_MS)) {
      await db.update(forms).set({ captchaTrippedAt: new Date() }).where(eq(forms.id, d.form.id));
      await writeAudit(db, { actor: { type: "system" }, action: "form.soft_limit", targetType: "form", targetId: d.form.id, meta: { perHour: SOFT_SUBMITS_PER_HOUR } });
      await notifyForm(db, { event: "form.busy", formId: d.form.id });
    }
    return outcome;
  }
  // Someone else's submit won the race and persisted first. The rights token
  // is derived from (responseId, rightsRotation), and rotation only moves on
  // an already-submitted row (the edit flow) — never while the row is a draft
  // — so both racers derive the same token and ours already matches theirs.
  // Only the thank-you text needs reading back, from what they actually stored.
  const after = await loadDraft(resumeToken);
  const stored = (after?.response.meta as { submitOutcome?: StoredSubmitOutcome } | undefined)?.submitOutcome;
  return stored ? { ok: true, responseId, rightsToken, rightsUrl: rightsUrlFor(rightsToken), thankYou: stored.thankYou, alreadySubmitted: true } : outcome;
}

class RaceLost extends Error {}
function withParams(url: string, params: Record<string, string>, answers: Answers, byKey: Map<string, Field>): string {
  const u = new URL(url);
  for (const [p, k] of Object.entries(params)) { const f = byKey.get(k); const v = f ? answers[f.id] : undefined; if (v !== undefined && v !== null) u.searchParams.set(p, typeof v === "object" ? JSON.stringify(v) : String(v)); }
  return u.toString();
}
