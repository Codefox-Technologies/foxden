import { createHash } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { isEmpty, type Field } from "@codefoxai/pampas-core";
import { pairedPeer } from "@codefox/shared/env";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { boardRead, boardsRead, recordMake, recordNote } from "@codefox/shared/suite/sechura-messages.ts";
import {
  PAMPAS_SECHURA_MAX_EXTRAS,
  PAMPAS_SECHURA_MAX_FILES,
  PAMPAS_SECHURA_VERSION,
  SECHURA_FILE_PATH,
  type PampasBoard,
  type PampasBoardField,
  type PampasRecordNoteRequest,
  type PampasRecordRequest,
} from "@codefox/shared/contracts/pampas-sechura.ts";
import { bugReportOrgId, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { type DestinationConfig, files } from "@/lib/db/schema";
import { servable } from "@/lib/files/signed-url";
import { answerText } from "@/lib/responses/answer-text";
import { getObject } from "@/lib/storage";
import type { DeliveryContext } from "./deliver";
import { type AttemptDetail, DeliveryHttpError, type WebhookOutcome } from "./webhook";

/**
 * `connectedBy` goes with every response, so Sechura makes the record as that person and stops the day they can
 * no longer add one.
 * Files go as references Sechura fetches back from this server, never as bytes. An edit or a deletion is a note on
 * the record: nothing there is removed, so a person's data is removed in Sechura by a person.
 */

/** Terminal: Sechura refused this response. No retry can change it. */
export class SechuraRefused extends Error {
  constructor(
    readonly reason: string,
    readonly detail?: AttemptDetail,
  ) {
    super(reason);
  }
}

/** The edit or deletion of a response that never became a record: there is nothing to note. */
export const SECHURA_NOTHING_TO_NOTE = "sechura_nothing_to_note";

/** Sechura's origin and the pair secret, or null while the link is off. */
export function sechuraPeer(): Peer | null {
  // The secret is this product's own setting; Sechura's address is the suite's (`SECHURA_ORIGIN`, or the apex).
  return pairedPeer("sechura", "PAMPAS_SECHURA_SECRET", { ...process.env, PAMPAS_SECHURA_SECRET: env().PAMPAS_SECHURA_SECRET });
}

type SechuraConfig = Extract<DestinationConfig, { type: "sechura" }>;

const ASK_TIMEOUT_MS = 6_000;
/** Sechura fetches the response's files before it answers. */
const RECORD_TIMEOUT_MS = 90_000;

export type SechuraBoards = { state: "found"; boards: PampasBoard[] } | { state: "no_access" } | { state: "unreachable" };

/** The boards this person may add records to in Sechura, or null while the link is off. */
export async function sechuraBoards(viewerEmail: string): Promise<SechuraBoards | null> {
  const peer = sechuraPeer();
  if (!peer) return null;
  const answer = await askPeer(boardsRead, { viewerEmail }, { from: "pampas", to: "sechura", peer, timeoutMs: ASK_TIMEOUT_MS });
  return answer.ok ? answer.data : { state: "unreachable" };
}

export type SechuraBoard =
  | { state: "found"; board: PampasBoard & { url: string }; fields: PampasBoardField[]; blocked: string[] }
  | { state: "no_access" | "gone" | "unreachable" };

/** One board's fields as this person may fill them, or null while the link is off. */
export async function sechuraBoard(viewerEmail: string, boardId: string): Promise<SechuraBoard | null> {
  const peer = sechuraPeer();
  if (!peer) return null;
  const answer = await askPeer(boardRead, { viewerEmail, boardId }, { from: "pampas", to: "sechura", peer, timeoutMs: ASK_TIMEOUT_MS });
  return answer.ok ? answer.data : { state: "unreachable" };
}

/** One answer as the contract sends it: a yes or no, a number, the words of the options ticked, or words. */
function sent(field: Field, value: unknown): string | number | boolean | string[] | null {
  if (isEmpty(value as never)) return null;
  if (typeof value === "boolean" || typeof value === "number") return value;
  const label = (id: unknown) => field.options?.find((o) => o.id === id)?.label ?? (typeof id === "string" && id.startsWith("other:") ? id.slice(6) : String(id));
  if (field.options && Array.isArray(value)) return value.map((v) => label(v).slice(0, 200)).slice(0, 100);
  if (field.options && typeof value === "string") return label(value).slice(0, 200);
  return answerText(field, value)?.slice(0, 20_000) ?? null;
}

type Ctx = Pick<DeliveryContext, "delivery" | "destination" | "form" | "definition" | "response" | "answers">;

const responseUrl = (ctx: Ctx) => `${env().BASE_URL}/forms/${ctx.form.id}/responses/${ctx.response.id}`;

/** The response's files Sechura may fetch, each with the board field its question is matched to (when that is one). */
async function fileRefs(ctx: Ctx, config: SechuraConfig): Promise<PampasRecordRequest["files"]> {
  const rows = await db.select().from(files).where(eq(files.responseId, ctx.response.id)).orderBy(asc(files.createdAt));
  const uploads = new Map(ctx.definition.fields.filter((f) => f.type === "file_upload").map((f) => [f.id, f.key]));
  const out: PampasRecordRequest["files"] = [];
  for (const f of rows) {
    const questionKey = uploads.get(f.fieldId);
    if (!questionKey || !servable(f) || out.length >= PAMPAS_SECHURA_MAX_FILES) continue;
    let bytes: Buffer;
    try {
      bytes = await getObject(f.storageKey);
    } catch {
      continue; // gone from the store: the response page says so too
    }
    out.push({
      fieldKey: Object.entries(config.mapping).find(([, q]) => q === questionKey)?.[0] ?? null,
      ref: {
        orgId: bugReportOrgId(),
        app: "pampas",
        objectId: f.id,
        filename: f.name.slice(0, 300) || "file",
        contentType: (f.sniffedMime ?? f.declaredMime).slice(0, 160) || "application/octet-stream",
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        href: `${env().BASE_URL}${SECHURA_FILE_PATH}/${encodeURIComponent(f.id)}`,
      },
    });
  }
  return out;
}

/** One response as Sechura's record door takes it. */
export async function renderSechuraRecord(ctx: Ctx, config: SechuraConfig): Promise<PampasRecordRequest> {
  const byKey = new Map(ctx.definition.fields.map((f) => [f.key, f]));
  const answerOf = new Map(ctx.answers.map((a) => [a.fieldKey, a.value]));
  const values: PampasRecordRequest["values"] = {};
  const matched = new Set<string>();
  for (const [fieldKey, questionKey] of Object.entries(config.mapping)) {
    const field = byKey.get(questionKey);
    // A question since removed from the form has no answer to send.
    if (!field) continue;
    matched.add(questionKey);
    if (field.type === "file_upload") continue;
    const value = sent(field, answerOf.get(questionKey));
    if (value !== null) values[fieldKey] = value;
  }
  const titleField = config.titleFieldKey ? byKey.get(config.titleFieldKey) : undefined;
  const named = titleField ? answerText(titleField, answerOf.get(titleField.key))?.replace(/\s+/g, " ").trim() : undefined;
  const extras: PampasRecordRequest["extras"] = [];
  for (const field of ctx.definition.fields) {
    if (matched.has(field.key) || field.key === titleField?.key || field.type === "file_upload" || extras.length >= PAMPAS_SECHURA_MAX_EXTRAS) continue;
    const text = answerText(field, answerOf.get(field.key));
    if (text) extras.push({ label: field.label.slice(0, 300), text: text.slice(0, 4000) });
  }
  return {
    v: PAMPAS_SECHURA_VERSION,
    destinationId: ctx.destination.id,
    responseId: ctx.response.id,
    viewerEmail: config.connectedBy,
    boardId: config.boardId,
    title: (named || `${ctx.form.name}: a response`).slice(0, 500),
    values,
    extras,
    files: await fileRefs(ctx, config),
    form: { id: ctx.form.id, name: ctx.form.name.slice(0, 200) },
    responseUrl: responseUrl(ctx),
    submittedAt: (ctx.response.submittedAt ?? ctx.response.startedAt).toISOString(),
  };
}

/** Sechura's refusal code, when the body is one. */
const saidError = (body: unknown): string | null => {
  const error = (body as { error?: unknown } | undefined)?.error;
  return typeof error === "string" && /^[a-z_]{1,40}$/.test(error) ? error : null;
};

export async function deliverSechura(ctx: DeliveryContext, config: SechuraConfig): Promise<WebhookOutcome | { outcome: "nothing" }> {
  const peer = sechuraPeer();
  // Retryable: the link may be set mid-backoff.
  if (!peer) throw new Error("sechura link missing");
  if (ctx.delivery.event !== "response.submitted") {
    const note: PampasRecordNoteRequest = {
      v: PAMPAS_SECHURA_VERSION,
      destinationId: ctx.destination.id,
      responseId: ctx.response.id,
      kind: ctx.delivery.event === "response.deleted" ? "deleted" : "edited",
      ref: ctx.delivery.id,
      responseUrl: ctx.delivery.event === "response.deleted" ? null : responseUrl(ctx),
    };
    const noted = await askPeer(recordNote, note, { from: "pampas", to: "sechura", peer, timeoutMs: ASK_TIMEOUT_MS });
    if (!noted.ok) throw new DeliveryHttpError({ statusCode: noted.why === "status" ? noted.status : undefined }, `sechura did not take the note (${noted.why})`);
    return noted.data.state === "unknown" ? { outcome: "nothing" } : { outcome: "delivered", detail: { statusCode: 200 } };
  }
  const made = await askPeer(recordMake, await renderSechuraRecord(ctx, config), { from: "pampas", to: "sechura", peer, timeoutMs: RECORD_TIMEOUT_MS });
  if (made.ok) return { outcome: "delivered", detail: { statusCode: 200, responseBody: JSON.stringify({ state: made.data.state, recordId: made.data.recordId, filesSkipped: made.data.filesSkipped }) } };
  if (made.why !== "status") throw new Error(`sechura did not answer (${made.why})`);
  const detail: AttemptDetail = { statusCode: made.status };
  const error = saidError(made.body);
  if (error && (made.status === 403 || made.status === 410 || made.status === 422)) throw new SechuraRefused(`sechura_${error}`, detail);
  if (error === "files_pending") throw new DeliveryHttpError(detail, "sechura_files_pending");
  throw new DeliveryHttpError(detail, `sechura returned ${made.status}`);
}
