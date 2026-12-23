import { eq } from "drizzle-orm";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { db } from "@/lib/db/client";
import { recipients } from "@/lib/db/schema";
import type { AnswerLine } from "@/lib/email/templates";
import { EXPORT_URL_TTL_MS, signedFileUrl } from "@/lib/files/signed-url";
import { filesForResponse } from "@/lib/responses/response-files";
import type { DeliveryContext } from "./deliver";

/**
 * The envelope is rendered to a string exactly once, and the same bytes are signed and sent: re-serializing would
 * break the signature.
 */

export type DeliveryEvent =
  | "response.submitted"
  | "response.edited"
  | "response.deleted"
  | "recipient.opened"
  | "recipient.started"
  | "test";

/** Ruling 4: a replay keeps the ORIGINAL delivery's id, so receivers dedupe on a stable id. */
export function envelopeEventId(delivery: { id: string; replayOf: string | null }): string {
  return delivery.replayOf ?? delivery.id;
}

/**
 * `response.deleted` carries only `{ id, status: "deleted" }`: the erasure signal must not send the erased
 * content again. File URLs are signed 7-day links, present only while the file is servable. `hidden` and `utm`
 * are client-supplied.
 */
export async function renderResponseEnvelope(ctx: DeliveryContext, event: DeliveryEvent, emittedAt: Date): Promise<string> {
  const head = {
    v: 1,
    source: "pampas",
    type: event,
    id: envelopeEventId(ctx.delivery),
    emittedAt: emittedAt.toISOString(),
    form: { id: ctx.form.id, key: ctx.form.key, version: ctx.version.number },
    // A test-mode response still fires destinations (the preview proves them),
    // so the receiver is told. Present only when true: a real envelope is unchanged.
    ...(ctx.response.testMode ? { testMode: true } : {}),
  };
  if (event === "response.deleted") {
    return JSON.stringify({ ...head, response: { id: ctx.response.id, status: "deleted" } });
  }

  const fileMap = await filesForResponse(ctx.response.id);
  const files: Array<{ fieldKey: string; name: string; size: number; url: string | null }> = [];
  for (const field of ctx.definition.fields) {
    for (const v of fileMap.get(field.id) ?? []) {
      files.push({
        fieldKey: field.key,
        name: v.name,
        size: v.size,
        url: v.servable && !v.expired ? signedFileUrl(v.fileId, EXPORT_URL_TTL_MS) : null,
      });
    }
  }

  let recipient: { id: string; email: string | null; name: string | null } | undefined;
  if (ctx.response.recipientId) {
    const [row] = await db.select().from(recipients).where(eq(recipients.id, ctx.response.recipientId)).limit(1);
    // Hard delete nulls email/name (§10) — they ride as null, never invented.
    if (row) recipient = { id: row.id, email: row.email, name: row.name };
  }

  const response = {
    id: ctx.response.id,
    status: ctx.response.status,
    submittedAt: ctx.response.submittedAt ? ctx.response.submittedAt.toISOString() : null,
    ...(ctx.response.verifiedEmail ? { verifiedEmail: ctx.response.verifiedEmail } : {}),
    ...(recipient ? { recipient } : {}),
    answers: Object.fromEntries(ctx.answers.map((a) => [a.fieldKey, a.value])),
    files,
    hidden: ctx.response.hidden,
    utm: ctx.response.utm,
    meta: { deviceClass: ctx.response.meta.deviceClass ?? null, durationMs: ctx.response.meta.durationMs ?? null },
  };
  return JSON.stringify({ ...head, response });
}

/** The recipient-subject envelope — no pinned version: recipient events have none. */
export function renderRecipientEnvelope(a: {
  delivery: { id: string; replayOf: string | null };
  form: { id: string; key: string };
  recipient: { id: string; email: string | null; name: string | null; status: string };
  event: DeliveryEvent;
  emittedAt: Date;
}): string {
  return JSON.stringify({
    v: 1,
    source: "pampas",
    type: a.event,
    id: envelopeEventId(a.delivery),
    emittedAt: a.emittedAt.toISOString(),
    form: { id: a.form.id, key: a.form.key },
    recipient: { id: a.recipient.id, email: a.recipient.email, name: a.recipient.name, status: a.recipient.status },
  });
}

/** No-oracle discipline: the attempt log stores the signature redacted, never the HMAC itself. */
export function redactRequestHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(h)) {
    out[name] = name.toLowerCase() === SIGNATURE_HEADER ? "sha256=[redacted]" : value;
  }
  return out;
}

/** Runs before a receiver's response body is logged. Longest first, so a substring cannot leave fragments. */
function collectNeedles(value: unknown, needles: Set<string>): void {
  if (typeof value === "string") {
    if (value.length >= 3) needles.add(value);
  } else if (Array.isArray(value)) {
    for (const element of value) collectNeedles(element, needles);
  } else if (value && typeof value === "object") {
    for (const leaf of Object.values(value)) collectNeedles(leaf, needles);
  }
}

export function scrubResponseBody(body: string, answers: AnswerLine[]): string {
  const needles = new Set<string>();
  for (const a of answers) {
    if (typeof a.text === "string" && a.text.length >= 3) needles.add(a.text);
    collectNeedles(a.value, needles);
  }
  let out = body;
  for (const needle of [...needles].sort((x, y) => y.length - x.length)) {
    out = out.split(needle).join("[scrubbed]");
  }
  return out.slice(0, 4096);
}
