import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { ZipFile } from "yazl";
import { evaluate, validateAnswers, LIMITS, type Answers, type AnswerIssue, type FormDefinition, type RightsView } from "@codefoxai/pampas-core";
import { publicFormTitle } from "@/lib/forms/public-payload";
import { db, type DbOrTx } from "@/lib/db/client";
import { answers as answersTable, deliveries, forms, formVersions, responses, responseRevisions } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { signedFilePath } from "@/lib/files/signed-url";
import { deleteObject, getObject } from "@/lib/storage";
import { dropFormExports } from "@/lib/exports/run";
import { newId } from "@/lib/ids";
import { RIGHTS_STEPUP_MAX_AGE_MS, sessionForRequest } from "@/lib/recipients/session";
import { enqueueResponseDeliveries } from "@/lib/destinations/enqueue";
import { answerText } from "./answer-text";
import { guardedPatternRunner } from "./pattern-guard";
import { bumpResponsesRevision } from "./revision";
import { deriveRightsToken, hashToken, rightsUrlFor } from "./tokens";
import { isPlainObject } from "./drafts";
import { filesForResponse } from "./response-files";
import { shownHidden } from "@/lib/responses/hidden";

/**
 * Response + form + pinned version by rights token — looked up BY HASH, so
 * the unique-index probe is the constant-time comparison (no token ever
 * string-compares). Deleted responses still load: the tombstone endpoints
 * (410 view, idempotent delete) need the row.
 */
export async function loadByRightsToken(token: string) {
  const [row] = await db
    .select({ response: responses, form: forms, version: formVersions })
    .from(responses)
    .innerJoin(forms, eq(forms.id, responses.formId))
    .innerJoin(formVersions, eq(formVersions.id, responses.versionId))
    .where(and(eq(responses.rightsTokenHash, hashToken(token)), inArray(responses.status, ["submitted", "edited"])))
    .limit(1);
  return row ?? null;
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadByRightsToken>>>;

/** Answer rows keyed by fieldId — the pinned definition supplies order and labels. */
async function answerValues(responseId: string): Promise<Map<string, unknown>> {
  const stored = await db
    .select({ fieldId: answersTable.fieldId, value: answersTable.value })
    .from(answersTable)
    .where(eq(answersTable.responseId, responseId));
  return new Map(stored.map((a) => [a.fieldId, a.value]));
}

/**
 * Step-up gate (ruling 8): a response that carries `verifiedEmail` was proven
 * to belong to an inbox — its rights link alone no longer unlocks anything.
 * Every entry point (view, edit, delete, download) additionally demands a
 * respondent session for the SAME recipient minted within the last 15 min.
 */
async function stepUpState(
  response: { verifiedEmail: string | null; recipientId: string | null },
  req: Request,
  now: Date = new Date(),
): Promise<"none_needed" | "fresh" | "required"> {
  if (response.verifiedEmail === null) return "none_needed";
  const s = await sessionForRequest(req, now);
  const fresh = s !== null && s.recipientId === response.recipientId && s.createdAt.getTime() > now.getTime() - RIGHTS_STEPUP_MAX_AGE_MS;
  return fresh ? "fresh" : "required";
}

/**
 * Ruling 15: the editing window is the PINNED version's `settings.editing`,
 * measured from the FIRST submittedAt — edits never extend it.
 */
function editWindowOpen(definition: FormDefinition, submittedAt: Date | null, now: Date): boolean {
  const editing = definition.settings.editing;
  if (editing?.enabled !== true || submittedAt === null) return false;
  const windowDays = editing.windowDays ?? 30;
  return now.getTime() < submittedAt.getTime() + windowDays * 86_400_000;
}

export async function rightsView(token: string, req: Request): Promise<{ ok: true; view: RightsView } | { ok: false; code: "rights_not_found" | "response_deleted" | "otp_required" }> {
  const d = await loadByRightsToken(token);
  if (!d) return { ok: false, code: "rights_not_found" };
  if (d.response.deletedAt !== null) return { ok: false, code: "response_deleted" };
  if ((await stepUpState(d.response, req)) === "required") return { ok: false, code: "otp_required" };
  const valueByFieldId = await answerValues(d.response.id);
  const fileMap = await filesForResponse(d.response.id);
  const answers: RightsView["answers"] = d.version.definition.fields
    .filter((f) => valueByFieldId.has(f.id))
    .map((f) => {
      const views = fileMap.get(f.id);
      // storageKey stays server-side — only fileId/name/size/expired (+ signed url) serialize
      const files = views?.map((v) => ({
        fileId: v.fileId,
        name: v.name,
        size: v.size,
        expired: v.expired,
        ...(v.servable && !v.expired ? { url: signedFilePath(v.fileId) } : {}),
      }));
      return { fieldKey: f.key, label: f.label, text: answerText(f, valueByFieldId.get(f.id)), ...(files ? { files } : {}) };
    });
  // §6: when the window is open the view doubles as the edit surface — the
  // PINNED definition plus the stored values its inputs re-open with.
  const editable = editWindowOpen(d.version.definition, d.response.submittedAt, new Date());
  return {
    ok: true,
    view: {
      responseId: d.response.id,
      formName: publicFormTitle(d),
      versionNumber: d.version.number,
      submittedAt: d.response.submittedAt?.toISOString() ?? null,
      answers,
      hidden: shownHidden(d.response.hidden),
      utm: d.response.utm,
      editable,
      ...(editable ? { definition: d.version.definition, values: Object.fromEntries(valueByFieldId) } : {}),
    },
  };
}

/**
 * The shared tombstone core (§10): set deletedAt, audit `response.delete`
 * under the PASSED actor, cancel pending deliveries, emit `response.deleted`,
 * bump the revision, drop the form's ready exports (their keys come back for
 * the caller's post-commit `purgeExportBytes`), inside the caller's tx. Idempotent (`alreadyDeleted`
 * when a concurrent delete won — the winner audited); NO deletion-ledger row
 * (the tombstone is restorable for 30 days — the hard-delete sweep ledgers).
 * Both the respondent rights path and the operator delete call this.
 */
export async function tombstoneResponse(
  tx: DbOrTx,
  response: { id: string; formId: string; suspectedSpam: boolean },
  actor: Actor,
  now: Date,
  /** Extra flat scalars merged into the `response.delete` audit meta (e.g. `{ keyLabel }`, plan 9 ruling 10). */
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<{ alreadyDeleted: boolean; exportKeys: string[] }> {
  const updated = await tx
    .update(responses)
    .set({ deletedAt: now })
    .where(and(eq(responses.id, response.id), isNull(responses.deletedAt)))
    .returning({ id: responses.id });
  if (updated.length === 0) {
    return { alreadyDeleted: true, exportKeys: [] }; // lost a concurrent-delete race; the winner audited
  }
  await writeAudit(tx, { actor, action: "response.delete", targetType: "response", targetId: response.id, meta: { formId: response.formId, ...auditMeta } });
  await tx
    .update(deliveries)
    .set({ status: "cancelled", updatedAt: now })
    .where(and(eq(deliveries.responseId, response.id), eq(deliveries.status, "pending")));
  // §10: the tombstone EMITS response.deleted — after the cancel, so the
  // erasure signal itself is never swept up in the cancellation.
  // §9: spam-flagged responses stay excluded from destinations until an operator accepts — no emission.
  if (!response.suspectedSpam) await enqueueResponseDeliveries(tx, response.formId, response.id, "response.deleted");
  await bumpResponsesRevision(tx, [response.formId]);
  return { alreadyDeleted: false, exportKeys: await dropFormExports(tx, response.formId) };
}

/** Post-commit, best-effort: an export's bytes are unreachable once its row is gone, and the ledger records the key. */
export async function purgeExportBytes(keys: string[]): Promise<void> {
  await Promise.all(keys.map((k) => deleteObject(k).catch(() => {})));
}

/**
 * Respondent tombstone delete (§10): the shared core under the respondent
 * actor, in one tx.
 */
export async function rightsDelete(token: string, req: Request, now: Date = new Date()): Promise<{ ok: true; alreadyDeleted: boolean } | { ok: false; code: "rights_not_found" | "otp_required" }> {
  const d = await loadByRightsToken(token);
  if (!d) return { ok: false, code: "rights_not_found" };
  if (d.response.deletedAt !== null) return { ok: true, alreadyDeleted: true };
  if ((await stepUpState(d.response, req, now)) === "required") return { ok: false, code: "otp_required" };
  let alreadyDeleted = false;
  let exportKeys: string[] = [];
  await db.transaction(async (tx) => {
    ({ alreadyDeleted, exportKeys } = await tombstoneResponse(tx, d.response, { type: "respondent" }, now));
  });
  await purgeExportBytes(exportKeys);
  return { ok: true, alreadyDeleted };
}

export async function rightsDownload(token: string, req: Request): Promise<{ ok: true; zip: Buffer; filename: string } | { ok: false; code: "rights_not_found" | "response_deleted" | "otp_required" }> {
  const d = await loadByRightsToken(token);
  if (!d) return { ok: false, code: "rights_not_found" };
  if (d.response.deletedAt !== null) return { ok: false, code: "response_deleted" };
  if ((await stepUpState(d.response, req)) === "required") return { ok: false, code: "otp_required" };
  return { ok: true, zip: await buildZip(d), filename: `your-answers-${d.response.id}.zip` };
}

type RightsEditOutcome =
  | { ok: true; rightsToken: string; rightsUrl: string; editedAt: string }
  | { ok: false; code: string; issues?: AnswerIssue[] };

/**
 * Respondent edit (§6): re-runs EXACTLY submit's validation path against the
 * PINNED version (evaluate with the response's stored `hidden`, visible-only,
 * validateAnswers), stores the PRIOR answers as a revision, rewrites the
 * answer rows, and rotates the rights token — the old link dies, the new one
 * is returned. Immutability is structural: the body is `{ answers }` and the
 * UPDATE touches only status/editedAt/updatedAt/rotation/tokenHash —
 * recipientId, verifiedEmail, hidden, utm and meta have no write path here.
 * `response.edited` fans out to subscribed destinations inside the same TX.
 * Concurrent edits: the UPDATE's rotation guard picks exactly one winner;
 * the loser answers `rights_not_found` (ruling 17 — the winner's rotation
 * already killed the loser's token, so the uniform 404 is the truth).
 */
export async function rightsEdit(token: string, req: Request, body: { answers: Answers }, now: Date = new Date()): Promise<RightsEditOutcome> {
  if (!isPlainObject(body.answers)) return { ok: false, code: "invalid_body" };
  if (JSON.stringify(body.answers).length > LIMITS.answerPayloadBytes) return { ok: false, code: "answers_too_large" };
  const d = await loadByRightsToken(token);
  if (!d) return { ok: false, code: "rights_not_found" };
  if (d.response.deletedAt !== null) return { ok: false, code: "response_deleted" };
  if ((await stepUpState(d.response, req, now)) === "required") return { ok: false, code: "otp_required" };
  const def = d.version.definition;
  if (!editWindowOpen(def, d.response.submittedAt, now)) return { ok: false, code: "editing_disabled" };

  // Ruling 10: file answers are not editable over this surface — incoming
  // values for file_upload and signature fields (a signature is its uploaded
  // PNG) are DISCARDED and the stored answers ride along verbatim (they also
  // feed the revision below, before substitution).
  const prior = await db
    .select({ fieldId: answersTable.fieldId, fieldKey: answersTable.fieldKey, value: answersTable.value })
    .from(answersTable)
    .where(eq(answersTable.responseId, d.response.id));
  const priorByFieldId = new Map(prior.map((p) => [p.fieldId, p.value]));
  const answers: Answers = { ...body.answers };
  for (const f of def.fields) {
    if (f.type !== "file_upload" && f.type !== "signature") continue;
    const stored = priorByFieldId.get(f.id);
    if (stored !== undefined) answers[f.id] = stored;
    else delete answers[f.id];
  }

  const lastPage = def.pages[def.pages.length - 1].id;
  const r = evaluate(def, answers, { now: now.toISOString().slice(0, 10), currentPageId: lastPage, hidden: d.response.hidden });
  // A stored file the edit's own answers now hide is dropped, not answered: the
  // respondent cannot clear it on this surface, so keeping it would fail the edit
  // as hidden_field_answered. A hidden field reads as absent to logic, so `r` holds.
  for (const f of def.fields) {
    if ((f.type === "file_upload" || f.type === "signature") && !r.visible.has(f.id)) delete answers[f.id];
  }
  const issues = validateAnswers(def, answers, r, guardedPatternRunner(d.form.id));
  if (issues.length) return { ok: false, code: issues[0].code, issues };

  const fieldsById = new Map(def.fields.map((f) => [f.id, f]));
  const rows = Object.entries(answers)
    .filter(([id]) => r.visible.has(id) && fieldsById.has(id))
    .map(([fieldId, value]) => {
      const f = fieldsById.get(fieldId)!;
      return { id: newId("ans"), responseId: d.response.id, formId: d.form.id, versionId: d.version.id, fieldId, fieldKey: f.key, value: value as never, text: answerText(f, value) };
    });

  const rotation = d.response.rightsRotation + 1;
  const newToken = deriveRightsToken(d.response.id, rotation);
  let raceLost = false;
  await db
    .transaction(async (tx) => {
      // The guarded UPDATE runs FIRST: the rotation predicate makes it the
      // claim that serializes concurrent edits — a loser exits here, before
      // touching answer rows (where two writers would deadlock or trip the
      // (response_id, field_id) unique index). Deleted-underneath races fail
      // the same guard via the deletedAt predicate.
      const updated = await tx
        .update(responses)
        .set({ status: "edited", editedAt: now, updatedAt: now, rightsRotation: rotation, rightsTokenHash: hashToken(newToken) })
        .where(and(eq(responses.id, d.response.id), isNull(responses.deletedAt), eq(responses.rightsRotation, d.response.rightsRotation)))
        .returning({ id: responses.id });
      if (updated.length === 0) throw new EditRaceLost(); // rotated or deleted underneath us — roll the whole edit back
      await tx.insert(responseRevisions).values({ id: newId("rev"), responseId: d.response.id, answers: prior, editedAt: now });
      await tx.delete(answersTable).where(eq(answersTable.responseId, d.response.id));
      if (rows.length) await tx.insert(answersTable).values(rows);
      const [{ n }] = await tx.select({ n: count() }).from(responseRevisions).where(eq(responseRevisions.responseId, d.response.id));
      await writeAudit(tx, { actor: { type: "respondent" }, action: "response.edit", targetType: "response", targetId: d.response.id, meta: { formId: d.response.formId, revision: n } });
      // §9: spam-flagged responses stay excluded from destinations until an operator accepts — no emission.
      if (!d.response.suspectedSpam) await enqueueResponseDeliveries(tx, d.response.formId, d.response.id, "response.edited");
      await bumpResponsesRevision(tx, [d.response.formId]);
    })
    .catch((e) => {
      if (e instanceof EditRaceLost) { raceLost = true; return; }
      throw e;
    });
  if (raceLost) return { ok: false, code: "rights_not_found" }; // ruling 17: the winner's rotation killed this token
  return { ok: true, rightsToken: newToken, rightsUrl: rightsUrlFor(newToken), editedAt: now.toISOString() };
}

class EditRaceLost extends Error {}

async function buildZip(d: Loaded): Promise<Buffer> {
  const def = d.version.definition;
  const valueByFieldId = await answerValues(d.response.id);
  const manifest = {
    form: { name: d.form.name, key: d.form.key },
    versionNumber: d.version.number,
    submittedAt: d.response.submittedAt?.toISOString() ?? null,
    answers: def.fields
      .filter((f) => valueByFieldId.has(f.id))
      .map((f) => ({ key: f.key, label: f.label, text: answerText(f, valueByFieldId.get(f.id)), value: valueByFieldId.get(f.id) ?? null })),
    hidden: shownHidden(d.response.hidden),
    utm: d.response.utm,
    // §10: "what text did they agree to" stays answerable — the pinned definition rides along
    definition: def,
  };
  const zip = new ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2)), "response.json");
  const keyByFieldId = new Map(def.fields.map((f) => [f.id, f.key]));
  const fileMap = await filesForResponse(d.response.id);
  const usedEntryNames = new Set<string>();
  for (const [fieldId, views] of fileMap) {
    const fieldKey = keyByFieldId.get(fieldId) ?? fieldId;
    for (const v of views) {
      if (!v.servable || v.expired) continue;
      // Sequential getObject buffering is fine: every file passed admission's
      // per-file cap, so the largest single buffer is bounded.
      const flatName = v.name.replace(/[\\/]/g, "_"); // no nested/escaping paths from a respondent-chosen name
      zip.addBuffer(await getObject(v.storageKey), uniqueEntryName(usedEntryNames, `files/${fieldKey}/`, flatName));
    }
  }
  zip.end();
  return collect(zip.outputStream);
}

/**
 * Same-named uploads on one field get -2, -3… suffixes before the extension —
 * respondent-chosen names are not unique, and a duplicate zip entry would make
 * yazl blow up the whole download.
 */
function uniqueEntryName(used: Set<string>, dir: string, name: string): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let candidate = dir + name;
  for (let n = 2; used.has(candidate); n++) candidate = `${dir}${stem}-${n}${ext}`;
  used.add(candidate);
  return candidate;
}

function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (c: Buffer) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
}
