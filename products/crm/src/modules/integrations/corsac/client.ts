import { z } from "zod/v3";
import { CORSAC_ID_SHAPE, corsacRequest, type CorsacCall, type CorsacConnection, type CorsacRequest } from "@codefox/shared/contracts/corsac-api.ts";
import { env } from "@/config/env";

/**
 * The outbound half of Corsac, over the suite's client (`@codefox/shared/contracts/corsac-api.ts`).
 * - The host is `CORSAC_ORIGIN` and nothing else: no URL from a payload is ever fetched, and a redirect is
 * an error.
 * - The key travels in the Authorization header only, never in a URL, a log line, a thrown message or a
 * returned `detail`: anything thrown from a job lands in `job_outbox.last_error`, which an admin can read.
 * - Nothing here throws. `retry` goes back on the outbox ladder, everything else is a verdict.
 * - No `server-only` import: the MCP runtime reaches this module under plain Node.
 */

export type CorsacFailReason =
  /** No key or no origin: the feature is dark on this instance. */
  | "not_configured"
  /** 401/403: the key is wrong, revoked, expired, or read-only. */
  | "auth"
  /** 404: the id does not exist, or belongs to somebody other than the key's owner. */
  | "not_found"
  /** 409: the document is not in a state that allows this (e.g. already sent). */
  | "conflict"
  /** 400/422 and the other 4xx: Corsac refused the request as written. */
  | "invalid"
  /** 429, 5xx, a timeout or a dropped connection: worth another attempt. */
  | "retry";

export type CorsacResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: CorsacFailReason; status?: number; detail?: string };

const recipientSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    role: z.enum(["signer", "cc"]),
    // Only a TEMPLATE's placeholders carry a role name: a draft's recipients are found by the binding Fennec
    // sent, never by this.
    roleName: z.string().nullable(),
    // Null for every CC and for signers added in the builder without an order.
    orderIndex: z.number().nullable(),
    // When this person finished, or refused: read before a document view rings anybody.
    completedAt: z.string().nullish(),
    declinedAt: z.string().nullish(),
    // First time this person opened the document; the sync records an open the webhook missed.
    viewedAt: z.string().nullish(),
  })
  .passthrough();

const fieldSchema = z
  .object({
    id: z.string(),
    recipientId: z.string(),
    type: z.string(),
    page: z.number(),
    x: z.number(),
    y: z.number(),
    // Fractions of the page, like x and y: `w` decides what a box can print.
    w: z.number(),
    h: z.number(),
    required: z.boolean(),
    readOnly: z.boolean(),
    label: z.string().nullable(),
    value: z.string().nullable(),
  })
  .passthrough();

const documentSchema = z
  .object({
    id: z.string(),
    kind: z.string(),
    title: z.string(),
    status: z.enum(["draft", "pending", "completed", "declined", "voided", "expired"]),
    sentAt: z.string().nullable(),
    completedAt: z.string().nullable(),
    recipients: z.array(recipientSchema),
    fields: z.array(fieldSchema),
    // A test document is practice: it never stamps a deal.
    testMode: z.boolean().optional(),
  })
  .passthrough();

export type CorsacDocument = z.infer<typeof documentSchema>;
export type CorsacDocumentStatus = CorsacDocument["status"];

export interface CreateFromTemplateBody {
  title?: string;
  bindings: Array<{ roleName: string; name: string; email: string }>;
  /** Keyed by the TEMPLATE's field ids. `readOnly` needs a value, and Corsac refuses it on a required field. */
  prefill?: Record<string, { value: string; readOnly?: boolean }>;
  /** Corsac keeps it only to draw an "Open in Customers" link on its document page. */
  source?: { app: "fennec"; kind: "deal"; id: string };
}

/**
 * Which answers are worth another attempt. 409 "Request in flight" is a retry: the original may yet create
 * the document. Every other 409 is a state conflict.
 */
export function statusReason(status: number, title?: string): Exclude<CorsacFailReason, "not_configured"> {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 409) return /in flight/i.test(title ?? "") ? "retry" : "conflict";
  if (status === 429 || status >= 500) return "retry";
  return "invalid";
}

function pin(): CorsacConnection | null {
  const { CORSAC_API_KEY: apiKey, CORSAC_ORIGIN } = env();
  if (!apiKey || !CORSAC_ORIGIN) return null;
  // The ORIGIN, not the configured string: a value with a path must not turn `/api/v1/...` into a request
  // underneath it.
  return { origin: new URL(CORSAC_ORIGIN).origin, apiKey };
}

/** Null when there is no pin. */
export function corsacDocumentUrl(documentId: string): string | null {
  const { CORSAC_ORIGIN } = env();
  if (!CORSAC_ORIGIN) return null;
  if (!CORSAC_ID_SHAPE.test(documentId)) return null;
  return `${new URL(CORSAC_ORIGIN).origin}/documents/${documentId}`;
}

/** Clamped. Corsac's own words about our request, never our key. */
async function problemOf(res: Response): Promise<{ title?: string; detail?: string }> {
  try {
    const body = (await res.json()) as { detail?: unknown; title?: unknown };
    const title = typeof body.title === "string" ? body.title.slice(0, 120) : undefined;
    const text = typeof body.detail === "string" ? body.detail : title ?? "";
    return { title, detail: text ? text.slice(0, 300) : undefined };
  } catch {
    return {};
  }
}

/** An id is refused before a request is built: `CORSAC_ID_SHAPE` says why. */
async function call<T>(
  name: CorsacCall,
  parse: (json: unknown) => T,
  opts: Pick<CorsacRequest, "id" | "query" | "body" | "idempotencyKey"> = {},
): Promise<CorsacResult<T>> {
  const target = pin();
  if (!target) return { ok: false, reason: "not_configured" };
  if (opts.id !== undefined && !CORSAC_ID_SHAPE.test(opts.id)) {
    return { ok: false, reason: "invalid", detail: "That is not a Corsac id" };
  }

  let res: Response;
  try {
    res = await corsacRequest(target, name, opts);
  } catch {
    // Never the error object: it can carry the request it failed on.
    return { ok: false, reason: "retry", detail: "Corsac did not answer" };
  }
  if (!res.ok) {
    const problem = await problemOf(res);
    return { ok: false, reason: statusReason(res.status, problem.title), status: res.status, detail: problem.detail };
  }
  try {
    return { ok: true, value: parse(res.status === 204 ? null : await res.json()) };
  } catch {
    return { ok: false, reason: "invalid", status: res.status, detail: "Corsac answered in a shape Fennec does not read" };
  }
}

const keyHolderSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    kind: z.enum(["person", "agent"]),
    role: z.string(),
  })
  .passthrough();

export type CorsacKeyHolder = z.infer<typeof keyHolderSchema>;

/**
 * An `agent`'s key reads every template shared with the organisation; a `person`'s sees only the templates
 * they made. A Corsac without the endpoint answers `not_found`.
 */
export function whoAmI(): Promise<CorsacResult<CorsacKeyHolder>> {
  return call("me", (json) => keyHolderSchema.parse(json));
}

/**
 * An agent's key lists the ones shared with the organisation, a person's key their own. The first page of
 * 100 only.
 */
export function listTemplates(): Promise<CorsacResult<Array<{ id: string; title: string }>>> {
  const row = z.object({ id: z.string(), title: z.string() }).passthrough();
  return call(
    "listTemplates",
    (json) => z.object({ data: z.array(row) }).parse(json).data.map(({ id, title }) => ({ id, title })),
    { query: { limit: "100" } },
  );
}

/** With its placeholder roles and the field ids a prefill is keyed by. */
export function getTemplate(templateId: string): Promise<CorsacResult<CorsacDocument>> {
  return call("getTemplate", (json) => documentSchema.parse(json), { id: templateId });
}

/**
 * UNSENT. `idempotencyKey` travels as Corsac's `Idempotency-Key`, so a retry cannot make a second document
 * (for the 24h Corsac keeps the key).
 */
export async function createFromTemplate(
  templateId: string,
  body: CreateFromTemplateBody,
  idempotencyKey: string,
): Promise<CorsacResult<CorsacDocument>> {
  const send = (sent: CreateFromTemplateBody) =>
    call("instantiate", (json) => documentSchema.parse(json), { id: templateId, body: sent, idempotencyKey });
  const result = await send(body);
  // An older Corsac refuses `source` as an unknown key, so try again without the link back. Its refusal
  // released the idempotency key (Corsac keeps only a 2xx), so the same key carries the second attempt.
  if (!result.ok && result.status === 422 && body.source && refusesSource(result.detail)) {
    const { source: _dropped, ...withoutSource } = body;
    return send(withoutSource);
  }
  return result;
}

/** A validation refusal that names `source` as a key it does not know. */
export function refusesSource(detail: string | undefined): boolean {
  return /Unrecognized key\(s\) in object:[^"]*'source'/.test(detail ?? "");
}

/** UNSENT. Never retried by itself: the PDF's bytes differ at each try, so no key could tell a repeat. */
export function createFromPdf(input: { pdf: Uint8Array; fileName: string; title: string; dealId: string }): Promise<CorsacResult<CorsacDocument>> {
  const form = new FormData();
  form.set("title", input.title);
  form.set("source_app", "fennec");
  form.set("source_kind", "deal");
  form.set("source_id", input.dealId);
  form.set("file", new Blob([new Uint8Array(input.pdf)], { type: "application/pdf" }), input.fileName);
  return call("createDocument", (json) => documentSchema.parse(json), { body: form });
}

export function addSigner(documentId: string, signer: { name: string; email: string }): Promise<CorsacResult<{ id: string }>> {
  return call("addRecipient", (json) => z.object({ id: z.string() }).passthrough().parse(json), { id: documentId, body: { ...signer, role: "signer" } });
}

/** In fractions of the page from its top left. */
export interface SignerBox {
  type: "name" | "signature" | "date";
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}
export function addBox(documentId: string, recipientId: string, box: SignerBox): Promise<CorsacResult<null>> {
  return call("addField", () => null, { id: documentId, body: { recipientId, ...box, required: true } });
}

export function getDocument(documentId: string): Promise<CorsacResult<CorsacDocument>> {
  return call("getDocument", (json) => documentSchema.parse(json), { id: documentId });
}

/** Corsac mails every signer its invitation; 409 when it is not a draft. */
/** `emailed` is false when that Corsac sends no mail; absent from a Corsac older than the field. */
export function sendDocument(documentId: string, idempotencyKey: string, mail: { emailSubject?: string; emailMessage?: string } = {}): Promise<CorsacResult<CorsacDocument & { emailed?: boolean }>> {
  return call("send", (json) => documentSchema.extend({ emailed: z.boolean().optional() }).parse(json), {
    id: documentId,
    body: mail,
    idempotencyKey,
  });
}

/**
 * Corsac refuses anything but an unsent draft, and has no way to change a box on one, so a rewritten line
 * is a new draft with the old one removed.
 */
export function deleteDraft(documentId: string): Promise<CorsacResult<null>> {
  return call("deleteDraft", () => null, { id: documentId });
}

/**
 * Live while the document is pending. A bearer credential for that signature, so it is fetched when asked
 * for and never stored.
 */
export function signingUrl(recipientId: string): Promise<CorsacResult<string>> {
  return call("signingUrl", (json) => z.object({ url: z.string().url() }).parse(json).url, { id: recipientId });
}
