import { z } from "zod/v3";
import { env } from "@/config/env";

/**
 * Fennec calling Corsac Sign — the outbound half, which did not exist before
 * the paper feature. The inbound half (`document.completed`) and the signed
 * file fetch are separate and unchanged.
 *
 * Seven calls and no more: read a template, make a draft from it, read a
 * document, send a draft, delete an unsent draft, fetch one signer's link, and
 * ask whose key this is. Every one of them exists on Corsac's `/api/v1` and is
 * tested there.
 *
 * The rules, each of which is a way this goes wrong:
 *   - The host is `CORSAC_ORIGIN` and nothing else. Paths are built here from
 *     ids; no URL that arrived in a payload is ever fetched, and a redirect is
 *     an error rather than something to follow off the pin.
 *   - The key travels in the Authorization header only. It is never in a URL,
 *     a log line, a thrown message or a returned `detail` — anything thrown
 *     from a job lands in `job_outbox.last_error`, which an admin can read.
 *   - Nothing here throws. A caller gets a reason, and decides: `retry` goes
 *     back on the outbox ladder, everything else is a verdict.
 *   - No `server-only` import: the MCP runtime reaches this module under plain
 *     Node (`mcp/runtime-import.test.ts`).
 */

export const CORSAC_TIMEOUT_MS = 15_000;

export type CorsacFailReason =
  /** No key or no origin — the feature is dark on this instance. */
  | "not_configured"
  /** 401/403: the key is wrong, revoked, expired, or read-only. */
  | "auth"
  /** 404: the id does not exist — or belongs to somebody other than the key's owner. */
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
    // Only a TEMPLATE's placeholders carry a role name: Corsac clears it on the
    // documents it instantiates, so a draft's recipients are found by the
    // binding Fennec sent, never by this.
    roleName: z.string().nullable(),
    // Null for every CC and for signers added in the builder without an order.
    orderIndex: z.number().nullable(),
    // When this person finished, or refused — read by the "still unsigned?"
    // check before a document view rings anybody (play 15).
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
    // Fractions of the page, like x and y — `w` decides what a box can print.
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
    // A test document is practice: it never stamps a deal (play 18).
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
  /** The record this document is for. Corsac keeps it only to draw an "Open in Fennec" link on its document page. */
  source?: { app: "fennec"; kind: "deal"; id: string };
}

/**
 * Pure, and tested: which answers are worth another attempt.
 *
 * Corsac's idempotency layer answers 409 "Request in flight" while an earlier
 * request with the same key is still running — the original may yet create
 * the document, so that one is a retry, not a verdict. Every other 409 is a
 * state conflict.
 */
export function statusReason(status: number, title?: string): Exclude<CorsacFailReason, "not_configured"> {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 409) return /in flight/i.test(title ?? "") ? "retry" : "conflict";
  if (status === 429 || status >= 500) return "retry";
  return "invalid";
}

/**
 * Corsac's ids are `doc_…`, `rcp_…`, `fld_…`. Anything else is refused before a
 * request is built: `encodeURIComponent` leaves `..` alone, and a URL parser
 * resolves `/api/v1/documents/..` to somewhere that is not a document.
 */
const CORSAC_ID = /^[A-Za-z0-9_-]{1,100}$/;

function pin(): { origin: string; key: string } | null {
  const { CORSAC_API_KEY: key, CORSAC_ORIGIN } = env();
  if (!key || !CORSAC_ORIGIN) return null;
  // The ORIGIN, not the configured string: a value with a path on it must not
  // turn `/api/v1/…` into a request somewhere underneath that path.
  return { origin: new URL(CORSAC_ORIGIN).origin, key };
}

/** Where a person opens a document in Corsac. Null when there is no pin. */
export function corsacDocumentUrl(documentId: string): string | null {
  const { CORSAC_ORIGIN } = env();
  if (!CORSAC_ORIGIN) return null;
  if (!CORSAC_ID.test(documentId)) return null;
  return `${new URL(CORSAC_ORIGIN).origin}/documents/${documentId}`;
}

/** Corsac's problem+json title and `detail`, clamped. Its own words about our request — never our key. */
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

async function call<T>(
  method: "GET" | "POST" | "DELETE",
  path: string[],
  parse: (json: unknown) => T,
  opts: { body?: unknown; idempotencyKey?: string } = {},
): Promise<CorsacResult<T>> {
  const target = pin();
  if (!target) return { ok: false, reason: "not_configured" };
  const ids = path.filter((_, i) => i % 2 === 1);
  if (!ids.every((part) => CORSAC_ID.test(part))) {
    return { ok: false, reason: "invalid", detail: "That is not a Corsac id" };
  }
  const url = new URL(path.join(""), target.origin);
  const headers: Record<string, string> = {
    authorization: `Bearer ${target.key}`,
    accept: "application/json",
  };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(CORSAC_TIMEOUT_MS),
    });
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
 * Whose key this instance holds (Corsac's `GET /api/v1/me`). An `agent` is the
 * organisation service identity, whose key reads every template shared with
 * the organisation; a `person`'s key sees only the templates they made. A
 * Corsac without the endpoint answers `not_found`.
 */
export function whoAmI(): Promise<CorsacResult<CorsacKeyHolder>> {
  return call("GET", ["/api/v1/me"], (json) => keyHolderSchema.parse(json));
}

/**
 * The templates this instance's key can draw from (`GET /api/v1/templates`): an
 * agent's key lists the ones shared with the organisation, a person's key their
 * own. Settings offers them by title instead of a typed id.
 * ponytail: the first page of 100; follow nextCursor when an instance has more.
 */
export function listTemplates(): Promise<CorsacResult<Array<{ id: string; title: string }>>> {
  const row = z.object({ id: z.string(), title: z.string() }).passthrough();
  return call("GET", ["/api/v1/templates?limit=100"], (json) =>
    z.object({ data: z.array(row) }).parse(json).data.map(({ id, title }) => ({ id, title })),
  );
}

/** A template, with its placeholder roles and the field ids a prefill is keyed by. */
export function getTemplate(templateId: string): Promise<CorsacResult<CorsacDocument>> {
  return call("GET", ["/api/v1/templates/", templateId], (json) => documentSchema.parse(json));
}

/**
 * A fresh, UNSENT draft from a template. `idempotencyKey` travels as Corsac's
 * `Idempotency-Key`, so a retry that gets past Fennec's own two checks still
 * cannot make a second document (for as long as Corsac keeps the key: 24h).
 */
export async function createFromTemplate(
  templateId: string,
  body: CreateFromTemplateBody,
  idempotencyKey: string,
): Promise<CorsacResult<CorsacDocument>> {
  const send = (sent: CreateFromTemplateBody) =>
    call("POST", ["/api/v1/templates/", templateId, "/documents"], (json) => documentSchema.parse(json), {
      body: sent,
      idempotencyKey,
    });
  const result = await send(body);
  // A Corsac older than `source` refuses it as an unknown key (its body is strict), and the document is worth
  // drawing without the link back, so the two products ship in either order. Its refusal released the idempotency
  // key (Corsac keeps only a 2xx), so the same key carries the second attempt.
  if (!result.ok && result.status === 422 && body.source && refusesSource(result.detail)) {
    const { source: _dropped, ...withoutSource } = body;
    return send(withoutSource);
  }
  return result;
}

/** Pure, and tested: a Corsac validation refusal that names `source` as a key it does not know. */
export function refusesSource(detail: string | undefined): boolean {
  return /Unrecognized key\(s\) in object:[^"]*'source'/.test(detail ?? "");
}

export function getDocument(documentId: string): Promise<CorsacResult<CorsacDocument>> {
  return call("GET", ["/api/v1/documents/", documentId], (json) => documentSchema.parse(json));
}

/** Send a draft. Corsac mails every signer its invitation; 409 when it is not a draft. */
/** Sends a draft. `emailed` is false when that Corsac sends no mail; absent from a Corsac older than the field. */
export function sendDocument(documentId: string, idempotencyKey: string): Promise<CorsacResult<CorsacDocument & { emailed?: boolean }>> {
  return call("POST", ["/api/v1/documents/", documentId, "/send"], (json) => documentSchema.extend({ emailed: z.boolean().optional() }).parse(json), {
    body: {},
    idempotencyKey,
  });
}

/**
 * Delete an unsent draft — Corsac refuses anything else. Used when a rep
 * rewrites the purpose line: Corsac has no way to change a box on a draft, so
 * the line is changed by drawing the draft again and removing the old one.
 */
export function deleteDraft(documentId: string): Promise<CorsacResult<null>> {
  return call("DELETE", ["/api/v1/documents/", documentId], () => null);
}

/**
 * One signer's signing link, for pasting into a call. Corsac's only sanctioned
 * egress for a signing token; live while the document is pending (409 before
 * send and after it closes). A bearer credential for that signature — so it is
 * fetched when asked for and never stored.
 */
export function signingUrl(recipientId: string): Promise<CorsacResult<string>> {
  return call("GET", ["/api/v1/recipients/", recipientId, "/signing-url"], (json) =>
    z.object({ url: z.string().url() }).parse(json).url,
  );
}
