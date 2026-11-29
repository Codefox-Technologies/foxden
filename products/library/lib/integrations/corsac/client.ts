/**
 * Corsac's `/api/v1`, as Library reaches it (design §11.4, §14): with the organisation
 * service identity's key (`CORSAC_API_KEY`, an agent's `csk_` key, WS1), never a person's. That key reaches
 * the templates the organisation shares in Corsac and the documents it made itself, nothing else.
 *
 * Every call Library makes is one row of `CORSAC_CALLS`, and each row follows Corsac's committed
 * OpenAPI document (products/corsac/lib/api/openapi.json), as the fake Corsac the tests
 * run against does (lib/test/corsac-fake.ts). A call outside the table is a review stopper.
 */
import { z } from "zod/v3";
import { corsac, gateSettings } from "@/lib/config/env";

export interface CorsacConnection {
  origin: string;
  apiKey: string;
}

/** The paths and methods Library calls, under `/api/v1`. */
export const CORSAC_CALLS = {
  me: { method: "GET", path: "/me" },
  listTemplates: { method: "GET", path: "/templates" },
  getTemplate: { method: "GET", path: "/templates/{id}" },
  instantiate: { method: "POST", path: "/templates/{id}/documents" },
  send: { method: "POST", path: "/documents/{id}/send" },
  getDocument: { method: "GET", path: "/documents/{id}" },
  voidDocument: { method: "POST", path: "/documents/{id}/void" },
  signingUrl: { method: "GET", path: "/recipients/{id}/signing-url" },
  /** The sealed PDF of a document the key made (H11's signed-document moment, lib/brain/moments/signed.ts). */
  download: { method: "GET", path: "/documents/{id}/download" },
} as const;
export type CorsacCall = keyof typeof CORSAC_CALLS;

/** Corsac said no, or could not be reached (`status` 0). `detail` is Corsac's own words, never a secret. */
export class CorsacError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    readonly detail: string | null,
  ) {
    super(detail ? `${title}: ${detail}` : title);
  }
  /** A refusal that asking again will not change: the template is gone or not shared, the body does not hold, the document moved on. */
  get final(): boolean {
    return this.status === 400 || this.status === 404 || this.status === 409 || this.status === 422;
  }
}

const recipient = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  roleName: z.string().nullable(),
  completedAt: z.string().nullable(),
  declinedAt: z.string().nullable(),
});
const field = z.object({ id: z.string(), recipientId: z.string(), type: z.string(), page: z.number(), label: z.string().nullable(), readOnly: z.boolean() });
export const corsacDocument = z.object({
  id: z.string(),
  kind: z.enum(["document", "template"]),
  title: z.string(),
  status: z.enum(["draft", "pending", "completed", "declined", "voided", "expired"]),
  testMode: z.boolean(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  voidedAt: z.string().nullable(),
  declinedAt: z.string().nullable(),
  recipients: z.array(recipient).optional(),
  fields: z.array(field).optional(),
});
export type CorsacDocument = z.infer<typeof corsacDocument>;

const me = z.object({ id: z.string(), name: z.string(), email: z.string(), kind: z.enum(["person", "agent"]), role: z.string() });
export type CorsacIdentity = z.infer<typeof me>;

/** The connection `CORSAC_ORIGIN` and `CORSAC_API_KEY` set up, or null. */
export const connection = (): CorsacConnection | null => corsac();

interface Ask {
  id?: string;
  query?: Record<string, string>;
  body?: unknown;
  /** Corsac's `Idempotency-Key`: a retried create or send returns the first answer instead of a second document. */
  idempotencyKey?: string;
  /** Gives up when it aborts; otherwise after `timeoutMs` (the gate's budget by default, as someone is usually waiting). */
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** The one request to Corsac every call makes; a refusal is read by the caller. */
async function request(conn: CorsacConnection, call: CorsacCall, a: Ask, accept: string): Promise<Response> {
  const { method, path } = CORSAC_CALLS[call];
  const url = new URL(`${conn.origin}/api/v1${path.replace("{id}", encodeURIComponent(a.id ?? ""))}`);
  for (const [k, v] of Object.entries(a.query ?? {})) url.searchParams.set(k, v);
  const timeout = AbortSignal.timeout(a.timeoutMs ?? gateSettings().budgetMs);
  try {
    return await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${conn.apiKey}`,
        accept,
        ...(a.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(a.idempotencyKey ? { "idempotency-key": a.idempotencyKey } : {}),
      },
      body: a.body === undefined ? undefined : JSON.stringify(a.body),
      signal: a.signal ? AbortSignal.any([a.signal, timeout]) : timeout,
      redirect: "error",
    });
  } catch (err) {
    throw new CorsacError(0, "Corsac did not answer", err instanceof Error ? err.message : String(err));
  }
}

async function refusal(res: Response): Promise<CorsacError> {
  const p = ((await res.json().catch(() => null)) ?? {}) as { title?: unknown; detail?: unknown };
  return new CorsacError(res.status, typeof p.title === "string" ? p.title : `HTTP ${res.status}`, typeof p.detail === "string" ? p.detail.slice(0, 300) : null);
}

async function ask(conn: CorsacConnection, call: CorsacCall, a: Ask = {}): Promise<unknown> {
  const res = await request(conn, call, a, "application/json");
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* A body that is not JSON is answered by its status below. */
  }
  if (!res.ok) {
    const p = (json ?? {}) as { title?: unknown; detail?: unknown };
    throw new CorsacError(res.status, typeof p.title === "string" ? p.title : `HTTP ${res.status}`, typeof p.detail === "string" ? p.detail.slice(0, 300) : null);
  }
  return json;
}

function parsed<T>(schema: z.ZodType<T>, value: unknown, call: CorsacCall): T {
  const out = schema.safeParse(value);
  if (!out.success) throw new CorsacError(0, `Corsac's answer to ${call} is not the shape Vulpes knows`, out.error.issues[0]?.message ?? null);
  return out.data;
}

/** Whose key Library holds (`GET /me`): the organisation service identity is an agent; a person's key is warned about. */
export const whoAmI = async (conn: CorsacConnection, a: Ask = {}): Promise<CorsacIdentity> => parsed(me, await ask(conn, "me", a), "me");

/** One page of the templates the key may see: its own, and every one the organisation shares (the `org` rung). Test templates included. */
export async function templatePage(conn: CorsacConnection, cursor: string | null, a: Ask = {}): Promise<{ data: CorsacDocument[]; nextCursor: string | null }> {
  const json = await ask(conn, "listTemplates", { ...a, query: { limit: "100", include_test: "true", ...(cursor ? { cursor } : {}) } });
  return parsed(z.object({ data: z.array(corsacDocument), nextCursor: z.string().nullable() }), json, "listTemplates");
}

/** A template with its roles and fields. */
export const getTemplate = async (conn: CorsacConnection, id: string, a: Ask = {}): Promise<CorsacDocument> => parsed(corsacDocument, await ask(conn, "getTemplate", { ...a, id }), "getTemplate");

export interface Instantiate {
  title?: string;
  bindings: Array<{ roleName: string; name: string; email: string }>;
  prefill?: Record<string, { value: string; readOnly?: boolean }>;
}

/** A draft made from a template, every role bound and its fields prefilled; the draft is the key's own. */
export const instantiate = async (conn: CorsacConnection, templateId: string, body: Instantiate, a: Ask = {}): Promise<CorsacDocument> =>
  parsed(corsacDocument, await ask(conn, "instantiate", { ...a, id: templateId, body }), "instantiate");

/** Sends a draft: Corsac mails each signer their link. */
export const send = async (conn: CorsacConnection, documentId: string, body: { signersMayDelegate: boolean }, a: Ask = {}): Promise<CorsacDocument> =>
  parsed(corsacDocument, await ask(conn, "send", { ...a, id: documentId, body }), "send");

/** A document the key made, with its recipients. Another's answers 404. */
export const getDocument = async (conn: CorsacConnection, documentId: string, a: Ask = {}): Promise<CorsacDocument> =>
  parsed(corsacDocument, await ask(conn, "getDocument", { ...a, id: documentId }), "getDocument");

/** Voids a draft or a document out for signature; Corsac tells its signers. */
export const voidDocument = async (conn: CorsacConnection, documentId: string, reason: string, a: Ask = {}): Promise<void> => {
  await ask(conn, "voidDocument", { ...a, id: documentId, body: { reason } });
};

/** The link a signer signs at, live only while the document is out for signature. Never kept, never logged; only ever an http(s) page, since a visitor is redirected to it. */
const webPage = z
  .string()
  .url()
  .refine((u) => /^https?:$/.test(new URL(u).protocol), "not a web page");
export const signingUrl = async (conn: CorsacConnection, recipientId: string, a: Ask = {}): Promise<string> =>
  parsed(z.object({ url: webPage }), await ask(conn, "signingUrl", { ...a, id: recipientId }), "signingUrl").url;

/**
 * The sealed PDF of a document the key made (its latest revision), at most `maxBytes`: a larger one is refused before
 * it is all read. Another's document answers 404, one not sealed yet 409, both as a `CorsacError`.
 */
export async function downloadSigned(conn: CorsacConnection, documentId: string, a: Ask & { maxBytes: number }): Promise<Uint8Array> {
  const res = await request(conn, "download", { ...a, id: documentId }, "application/pdf");
  if (!res.ok) throw await refusal(res);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > a.maxBytes) {
    await res.body?.cancel();
    throw new CorsacError(413, "The signed copy is larger than Vulpes takes for one file", null);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > a.maxBytes) throw new CorsacError(413, "The signed copy is larger than Vulpes takes for one file", null);
  if (bytes.length === 0) throw new CorsacError(502, "Corsac sent an empty signed copy", null);
  return bytes;
}
