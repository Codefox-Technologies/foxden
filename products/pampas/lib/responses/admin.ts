import { and, desc, eq, gt, inArray, isNotNull, sql as dsql } from "drizzle-orm";
import { resolvePiping, type FormDefinition } from "@codefoxai/pampas-core";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { db } from "@/lib/db/client";
import { answers as answersTable, formVersions, recipients, responses, responseRevisions } from "@/lib/db/schema";
import { enqueueResponseDeliveries } from "@/lib/destinations/enqueue";
import { notifyForm } from "@/lib/notifications/service";
import { announceResponse } from "@/lib/suite-events/responses";
import { signedFilePath } from "@/lib/files/signed-url";
import { TOMBSTONE_GRACE_MS } from "@/lib/retention/sweep";
import { answerText } from "./answer-text";
import type { ResponseFilter } from "./filter";
import { responseListConditions, type ResponseListNarrow } from "./list-query";
import { filesForResponse } from "./response-files";
import { bumpResponsesRevision } from "./revision";
import { purgeExportBytes, tombstoneResponse } from "./rights";
import { shownHidden } from "@/lib/responses/hidden";

/** One page of the dashboard list; the page says "1–200 of N" and links to the next. */
export const RESPONSE_LIST_LIMIT = 200;

export type { ResponseListNarrow };

const listConditions = responseListConditions;

const LIST_ORDER = dsql`${responses.submittedAt} desc nulls last, ${responses.id} desc`;

export interface ResponseListRow {
  id: string;
  status: string;
  submittedAt: Date | null;
  testMode: boolean;
  suspectedSpam: boolean;
  spamReasons: string[];
  versionNumber: number;
  verifiedEmail: string | null;
  deletedAt: Date | null;
  /** Recipient's stored email; "recipient (purged)" when the row survives nulled (§10 hard delete); null when anonymous or the row is gone. */
  recipientEmail: string | null;
}

function selectListRows() {
  return db
    .select({
      id: responses.id,
      status: responses.status,
      submittedAt: responses.submittedAt,
      testMode: responses.testMode,
      suspectedSpam: responses.suspectedSpam,
      spamReasons: responses.spamReasons,
      versionNumber: formVersions.number,
      verifiedEmail: responses.verifiedEmail,
      deletedAt: responses.deletedAt,
      recipientRowId: recipients.id,
      recipientRowEmail: recipients.email,
    })
    .from(responses)
    .innerJoin(formVersions, eq(formVersions.id, responses.versionId))
    .leftJoin(recipients, eq(recipients.id, responses.recipientId));
}

function withRecipientEmail<T extends { recipientRowId: string | null; recipientRowEmail: string | null }>(rows: T[]) {
  return rows.map(({ recipientRowId, recipientRowEmail, ...row }) => ({
    ...row,
    recipientEmail: recipientRowId === null ? null : recipientRowEmail ?? "recipient (purged)",
  }));
}

/**
 * Submitted/edited responses of a form (never drafts), newest first, one
 * page of RESPONSE_LIST_LIMIT from `offset`. Tombstoned rows stay out of "all"/"spam" and are
 * exactly what "deleted" selects (§10's restorable-30-days view). `verified`
 * partitions on verifiedEmail (§9: written only by an OTP-verified submit);
 * `recipientId` narrows to one recipient's responses (§7).
 */
export async function listResponses(
  formId: string,
  opts: ResponseFilter,
  narrow: ResponseListNarrow = {},
  offset = 0,
): Promise<ResponseListRow[]> {
  const rows = await selectListRows()
    .where(and(...listConditions(formId, opts, narrow)))
    .orderBy(LIST_ORDER)
    .limit(RESPONSE_LIST_LIMIT)
    .offset(offset);
  return withRecipientEmail(rows);
}

/** How many rows `listResponses` pages through for the same filter. */
export async function countListResponses(formId: string, opts: ResponseFilter, narrow: ResponseListNarrow = {}): Promise<number> {
  const [row] = await db.select({ n: dsql<number>`count(*)::int` }).from(responses).where(and(...listConditions(formId, opts, narrow)));
  return row?.n ?? 0;
}

/** The responses either side of one in the list's order under the same filter; both null when it is not in that list. */
export async function adjacentResponses(
  formId: string,
  opts: ResponseFilter,
  narrow: ResponseListNarrow,
  responseId: string,
): Promise<{ previous: string | null; next: string | null }> {
  const ordered = db
    .select({
      id: responses.id,
      previous: dsql<string | null>`lag(${responses.id}) over (order by ${LIST_ORDER})`.as("previous"),
      next: dsql<string | null>`lead(${responses.id}) over (order by ${LIST_ORDER})`.as("next"),
    })
    .from(responses)
    .where(and(...listConditions(formId, opts, narrow)))
    .as("ordered");
  const [row] = await db.select().from(ordered).where(eq(ordered.id, responseId)).limit(1);
  return { previous: row?.previous ?? null, next: row?.next ?? null };
}

/** Each response's answer text for the given field keys, for the list's answer columns. */
export async function answerPreviews(responseIds: readonly string[], fieldKeys: readonly string[]): Promise<Map<string, Map<string, string>>> {
  if (responseIds.length === 0 || fieldKeys.length === 0) return new Map();
  const rows = await db
    .select({ responseId: answersTable.responseId, fieldKey: answersTable.fieldKey, text: answersTable.text })
    .from(answersTable)
    .where(and(inArray(answersTable.responseId, [...responseIds]), inArray(answersTable.fieldKey, [...fieldKeys])));
  const out = new Map<string, Map<string, string>>();
  for (const row of rows) {
    if (!row.text) continue;
    const bucket = out.get(row.responseId) ?? new Map<string, string>();
    bucket.set(row.fieldKey, row.text);
    out.set(row.responseId, bucket);
  }
  return out;
}

/**
 * The address each response typed into its version's first email field, by
 * response id. Unverified, so the list shows it as given rather than as the
 * verified email or the recipient; without it every row of an open form read
 * "Anonymous".
 */
export async function givenEmails(formId: string, responseIds: readonly string[]): Promise<Map<string, string>> {
  if (responseIds.length === 0) return new Map();
  const versions = await db
    .select({ id: formVersions.id, definition: formVersions.definition })
    .from(formVersions)
    .where(eq(formVersions.formId, formId));
  const emailField = new Map(versions.flatMap((version) => {
    const field = (version.definition as FormDefinition).fields.find((f) => f.type === "email");
    return field ? [[version.id, field.id] as const] : [];
  }));
  if (emailField.size === 0) return new Map();
  const rows = await db
    .select({ responseId: answersTable.responseId, versionId: answersTable.versionId, fieldId: answersTable.fieldId, text: answersTable.text })
    .from(answersTable)
    .where(and(inArray(answersTable.responseId, [...responseIds]), inArray(answersTable.fieldId, [...new Set(emailField.values())])));
  return new Map(rows.flatMap((row) => (row.text && emailField.get(row.versionId) === row.fieldId ? [[row.responseId, row.text] as const] : [])));
}

/**
 * The /api/v1 keyset variant of `listResponses` — that function stays exactly
 * as the dashboard uses it (200-cap, no cursor). Same conditions via
 * `responseListConditions`; ORDER BY `(submitted_at, id)` both DESC at
 * MILLISECOND precision (the forms list's idiom: cursors round-trip through
 * JS Dates while Postgres stores microseconds, so ordering and comparison use
 * the truncated value — the id tiebreaks). Fetches `limit + 1` rows so the
 * caller can decide `nextCursor` from the overflow row.
 */
export async function listResponsesPage(
  formId: string,
  filter: ResponseFilter,
  page: { limit: number; cursor: { k: string; id: string } | null; narrow?: ResponseListNarrow },
): Promise<ResponseListRow[]> {
  const submittedMs = dsql`date_trunc('milliseconds', ${responses.submittedAt})`;
  const rows = await selectListRows()
    .where(and(
      ...responseListConditions(formId, filter, page.narrow ?? {}),
      page.cursor
        ? dsql`(${submittedMs}, ${responses.id}) < (${page.cursor.k}::timestamptz, ${page.cursor.id})`
        : undefined,
    ))
    .orderBy(desc(submittedMs), desc(responses.id))
    .limit(page.limit + 1);
  return withRecipientEmail(rows);
}

/**
 * Operator tombstone (§11's `delete_response`): the same shared core as the
 * respondent rights delete — deletedAt, pending deliveries cancelled,
 * `response.deleted` emitted, `response.delete` audited under the PASSED
 * actor. A response the formId doesn't own is *missing*, never forbidden
 * (uniform 404 discipline). Idempotent: a second delete answers
 * `alreadyDeleted: true` with no second audit.
 */
export async function deleteResponseAsOperator(
  formId: string,
  responseId: string,
  actor: Actor,
  /** Extra flat scalars merged into the audit meta (e.g. `{ keyLabel }`, plan 9 ruling 10). */
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<{ ok: true; alreadyDeleted: boolean } | { ok: false; code: "response_not_found" }> {
  const [response] = await db
    .select({ id: responses.id, formId: responses.formId, suspectedSpam: responses.suspectedSpam, deletedAt: responses.deletedAt })
    .from(responses)
    .where(and(eq(responses.id, responseId), eq(responses.formId, formId)))
    .limit(1);
  if (!response) return { ok: false, code: "response_not_found" };
  if (response.deletedAt !== null) return { ok: true, alreadyDeleted: true };
  let alreadyDeleted = false;
  let exportKeys: string[] = [];
  const now = new Date();
  await db.transaction(async (tx) => {
    ({ alreadyDeleted, exportKeys } = await tombstoneResponse(tx, response, actor, now, auditMeta));
  });
  await purgeExportBytes(exportKeys);
  return { ok: true, alreadyDeleted };
}

/**
 * Clear the spam flag on a flagged response and release the deliveries the
 * flag held back (§9's "accept"). Lifted from `acceptResponseAction` so the
 * dashboard, the API and MCP accept through one function; the conditional
 * UPDATE is the whole guard — a response that is not flagged matches nothing
 * and answers `not_flagged`, so a double-accept never re-enqueues deliveries.
 */
export async function acceptResponseAsOperator(
  formId: string,
  responseId: string,
  actor: Actor,
  auditMeta?: Record<string, string | number | boolean | null>,
): Promise<{ ok: true; deliveries: number } | { ok: false; code: "not_flagged" }> {
  const result = await db.transaction(async (tx) => {
    const rows = await tx
      .update(responses)
      .set({ suspectedSpam: false })
      .where(and(
        eq(responses.id, responseId),
        eq(responses.formId, formId),
        eq(responses.suspectedSpam, true),
      ))
      .returning({ id: responses.id, verifiedEmail: responses.verifiedEmail });
    if (rows.length === 0) return { ok: false, code: "not_flagged" } as const;
    const deliveries = await enqueueResponseDeliveries(tx, formId, responseId, "response.submitted", {
      verified: Boolean(rows[0].verifiedEmail),
    });
    // Released to the suite as it is to the destinations: this is the moment the response is told.
    await announceResponse(tx, responseId);
    await writeAudit(tx, {
      actor,
      action: "response.spam_accept",
      targetType: "response",
      targetId: responseId,
      meta: { deliveries, ...auditMeta },
    });
    await bumpResponsesRevision(tx, [formId]);
    return { ok: true, deliveries } as const;
  });
  // An accepted response is a new response to everyone else, as it is to the destinations it releases.
  if (result.ok) await notifyForm(db, { event: "response.submitted", formId, responseId, actorId: actor.type === "user" ? actor.id : null });
  return result;
}

/**
 * Restore a tombstoned response while it is inside the 30-day grace window
 * (§10 "restorable for 30 days"). Lifted from `restoreResponseAction`: the
 * conditional UPDATE is the whole guard — outside the window, already
 * restored, or another form's id all match nothing. Deliveries cancelled by
 * the deletion stay cancelled; restoring never re-fires them.
 */
export async function restoreResponseAsOperator(
  formId: string,
  responseId: string,
  actor: Actor,
  auditMeta?: Record<string, string | number | boolean | null>,
  now: Date = new Date(),
): Promise<{ ok: true } | { ok: false; code: "not_restorable" }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(responses)
      .set({ deletedAt: null })
      .where(and(
        eq(responses.id, responseId),
        eq(responses.formId, formId),
        isNotNull(responses.deletedAt),
        gt(responses.deletedAt, new Date(now.getTime() - TOMBSTONE_GRACE_MS)),
      ))
      .returning({ id: responses.id });
    if (rows.length === 0) return { ok: false, code: "not_restorable" } as const;
    await writeAudit(tx, {
      actor,
      action: "response.restore",
      targetType: "response",
      targetId: responseId,
      meta: { formId, ...auditMeta },
    });
    await bumpResponsesRevision(tx, [formId]);
    return { ok: true } as const;
  });
}

interface ResponseDetail {
  response: {
    id: string;
    status: string;
    submittedAt: Date | null;
    editedAt: Date | null;
    durationMs: number | null;
    testMode: boolean;
    suspectedSpam: boolean;
    spamReasons: string[];
    versionNumber: number;
    verifiedEmail: string | null;
    hidden: Record<string, string>;
    utm: Record<string, string>;
    deletedAt: Date | null;
  };
  answers: Array<{
    fieldKey: string;
    label: string;
    pageId: string;
    text: string | null;
    /** file_upload answers only — 1-hour signed paths; url null once expired. storageKey never serializes here. */
    files?: Array<{ fileId: string; name: string; size: number; expired: boolean; url: string | null }>;
  }>;
  /** Prior answers kept by each respondent edit (§6), newest first. */
  revisions: Array<{ id: string; editedAt: string; answers: Array<{ fieldKey: string; label: string; text: string }> }>;
  /** Null when anonymous — or when the recipient row was swept away; email null when hard delete nulled it (§10). */
  recipient: { email: string | null; authMode: string; status: string } | null;
  definition: FormDefinition;
}

/**
 * One response with its answers labelled from the PINNED version's definition,
 * in definition order. Null when the id is unknown — or belongs to another
 * form (leak guard: the form id in the URL never reads across forms).
 */
export async function getResponseDetail(formId: string, responseId: string): Promise<ResponseDetail | null> {
  const [row] = await db
    .select({ response: responses, versionNumber: formVersions.number, definition: formVersions.definition })
    .from(responses)
    .innerJoin(formVersions, eq(formVersions.id, responses.versionId))
    .where(and(eq(responses.id, responseId), eq(responses.formId, formId)))
    .limit(1);
  if (!row) return null;

  const stored = await db
    .select({ fieldId: answersTable.fieldId, value: answersTable.value })
    .from(answersTable)
    .where(eq(answersTable.responseId, responseId));
  const valueByFieldId = new Map(stored.map((a) => [a.fieldId, a.value]));
  const fileMap = await filesForResponse(responseId);

  const revisionRows = await db
    .select({ id: responseRevisions.id, editedAt: responseRevisions.editedAt, answers: responseRevisions.answers })
    .from(responseRevisions)
    .where(eq(responseRevisions.responseId, responseId))
    .orderBy(desc(responseRevisions.editedAt));
  const [recipient] = row.response.recipientId
    ? await db
        .select({ email: recipients.email, authMode: recipients.authMode, status: recipients.status })
        .from(recipients)
        .where(eq(recipients.id, row.response.recipientId))
        .limit(1)
    : [];
  const fieldsById = new Map(row.definition.fields.map((f) => [f.id, f]));
  const fieldOrder = new Map(row.definition.fields.map((f, i) => [f.id, i]));
  // A label that pipes an earlier answer reads as the respondent saw it: this response's own answers, its hidden fields.
  const scope = {
    answers: Object.fromEntries(valueByFieldId) as never,
    fieldsByKey: new Map(row.definition.fields.map((f) => [f.key, f])),
    variables: {},
    hidden: shownHidden(row.response.hidden),
  };
  const label = (text: string) => resolvePiping(text, scope);

  return {
    response: {
      id: row.response.id,
      status: row.response.status,
      submittedAt: row.response.submittedAt,
      editedAt: row.response.editedAt,
      durationMs: row.response.meta.durationMs ?? null,
      testMode: row.response.testMode,
      suspectedSpam: row.response.suspectedSpam,
      spamReasons: row.response.spamReasons,
      versionNumber: row.versionNumber,
      verifiedEmail: row.response.verifiedEmail,
      // A destination's handle is that delivery's only (lib/responses/hidden.ts).
      hidden: shownHidden(row.response.hidden),
      utm: row.response.utm,
      deletedAt: row.response.deletedAt,
    },
    answers: row.definition.fields
      .filter((f) => valueByFieldId.has(f.id))
      .map((f) => {
        // storageKey stays server-side — only fileId/name/size/expired + a 1-hour signed path serialize
        const files = fileMap.get(f.id)?.map((v) => ({
          fileId: v.fileId,
          name: v.name,
          size: v.size,
          expired: v.expired,
          url: v.servable && !v.expired ? signedFilePath(v.fileId) : null,
        }));
        return { fieldKey: f.key, label: label(f.label), pageId: f.pageId, text: answerText(f, valueByFieldId.get(f.id)), ...(files ? { files } : {}) };
      }),
    revisions: revisionRows.map((rev) => ({
      id: rev.id,
      editedAt: rev.editedAt.toISOString(),
      answers: [...rev.answers]
        .sort((a, b) => (fieldOrder.get(a.fieldId) ?? Number.MAX_SAFE_INTEGER) - (fieldOrder.get(b.fieldId) ?? Number.MAX_SAFE_INTEGER))
        .map((a) => {
          const f = fieldsById.get(a.fieldId);
          // a fieldId the pinned definition no longer knows: stored key + raw JSON
          return f
            ? { fieldKey: f.key, label: label(f.label), text: answerText(f, a.value) ?? "" }
            : { fieldKey: a.fieldKey, label: a.fieldKey, text: JSON.stringify(a.value ?? null) };
        }),
    })),
    recipient: recipient ?? null,
    definition: row.definition,
  };
}
