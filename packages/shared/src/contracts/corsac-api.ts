/**
 * Corsac's `/api/v1`, as another suite product reaches it to have something signed: one client, written once.
 *
 * A caller holds the `csk_` key of its own link (`<caller>->corsac` in `../env/links.ts`: `CORSAC_API_KEY` at the
 * caller, and Corsac's worker turns its end into an agent the box vouches for). That key acts as the company, never as
 * a person: it reaches the templates the organisation shares in Corsac and the documents it made itself, nothing else.
 * Before this module each caller carried a copy of the same request, the same error and the same reading of a
 * document; they are made here instead:
 *
 * - **Every call is one row of {@link CORSAC_CALLS}**, each a path and method Corsac serves
 *   (products/corsac/app/api/v1). A call outside the table does not compile.
 * - **The key travels in the `Authorization` header only**: never in a URL, and never in a thrown title or detail.
 * - **The host is the connection's origin and nothing else.** Paths are built here from the table and an id; no
 *   address that arrived in an answer is ever asked, and a redirect is an error rather than something to follow with
 *   the key.
 * - **Every call has a deadline**, and a caller's own signal ends it too.
 *
 * Two layers. {@link corsacRequest} is the one request, for a caller that reads the answer its own way.
 * {@link corsacClient} is the whole client over it: each call answers what Corsac sent, read by one schema, or throws
 * a {@link CorsacError}. What stays in a product is a binding: its app id, and the connection its environment names.
 *
 * Reads no environment (this package's rule 3) and imports no `server-only`: a worker and a script reach it under
 * plain Node.
 */
import { z } from "zod/v3";
import { SUITE_APPS } from "../apps/registry.ts";
import type { AppId } from "./events.ts";

/** Corsac's origin and the caller's key for it. Configuration, never input. */
export interface CorsacConnection {
  origin: string;
  apiKey: string;
}

/** How long one call may take unless the caller says otherwise: a person is usually waiting. */
export const CORSAC_TIMEOUT_MS = 15_000;

/** The paths and methods the suite calls, under `/api/v1`. */
export const CORSAC_CALLS = {
  me: { method: "GET", path: "/me" },
  listTemplates: { method: "GET", path: "/templates" },
  getTemplate: { method: "GET", path: "/templates/{id}" },
  instantiate: { method: "POST", path: "/templates/{id}/documents" },
  /** A draft from a PDF of the caller's own (multipart), then its people and the boxes they fill. */
  createDocument: { method: "POST", path: "/documents" },
  addRecipient: { method: "POST", path: "/documents/{id}/recipients" },
  addField: { method: "POST", path: "/documents/{id}/fields" },
  send: { method: "POST", path: "/documents/{id}/send" },
  getDocument: { method: "GET", path: "/documents/{id}" },
  voidDocument: { method: "POST", path: "/documents/{id}/void" },
  deleteDraft: { method: "DELETE", path: "/documents/{id}" },
  signingUrl: { method: "GET", path: "/recipients/{id}/signing-url" },
  /** The sealed PDF of a document the key made. */
  download: { method: "GET", path: "/documents/{id}/download" },
} as const;
export type CorsacCall = keyof typeof CORSAC_CALLS;

/**
 * Corsac's ids are `doc_…`, `rcp_…`, `fld_…`. `encodeURIComponent` leaves `..` alone, and a URL parser resolves
 * `/api/v1/documents/..` to somewhere that is not a document: a caller whose id can come from a person or a payload
 * tests it against this before it asks.
 */
export const CORSAC_ID_SHAPE = /^[A-Za-z0-9_-]{1,100}$/;

/** Corsac said no, or could not be reached (`status` 0). `detail` is Corsac's own words, never a secret. */
export class CorsacError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string | null;
  constructor(status: number, title: string, detail: string | null) {
    super(detail ? `${title}: ${detail}` : title);
    this.status = status;
    this.title = title;
    this.detail = detail;
  }
}

/** What a caller may say about one call. */
export interface CorsacAsk {
  /** Corsac's `Idempotency-Key`: a retried create or send returns the first answer instead of a second document. */
  idempotencyKey?: string;
  /** Gives up when it aborts; otherwise after `timeoutMs`. */
  signal?: AbortSignal;
  timeoutMs?: number;
  /** `no-store` unless said: fetch then sends `Cache-Control: no-cache` too. */
  cache?: RequestCache;
  /** Answers in place of the network: a test, or a product's practice Corsac. */
  fetchImpl?: typeof fetch;
}

/** One request: the call's id, query and body beside what the caller said about it. */
export interface CorsacRequest extends CorsacAsk {
  id?: string;
  query?: Record<string, string>;
  body?: unknown;
  /** What is read back: JSON, unless the call is for the sealed PDF. */
  accept?: string;
}

/**
 * The one request to Corsac every call makes. Answers Corsac's response, whatever its status, for the caller to read;
 * throws a {@link CorsacError} of status 0 when there was no answer (refused, reset, a redirect, the deadline).
 */
export async function corsacRequest(conn: CorsacConnection, call: CorsacCall, r: CorsacRequest = {}): Promise<Response> {
  const { method, path } = CORSAC_CALLS[call];
  const url = new URL(`${conn.origin}/api/v1${path.replace("{id}", encodeURIComponent(r.id ?? ""))}`);
  for (const [k, v] of Object.entries(r.query ?? {})) url.searchParams.set(k, v);
  const timeout = AbortSignal.timeout(r.timeoutMs ?? CORSAC_TIMEOUT_MS);
  // A form carries its own content type, with the boundary only fetch knows.
  const form = r.body instanceof FormData ? r.body : null;
  try {
    return await (r.fetchImpl ?? fetch)(url, {
      method,
      headers: {
        authorization: `Bearer ${conn.apiKey}`,
        accept: r.accept ?? "application/json",
        ...(r.body !== undefined && !form ? { "content-type": "application/json" } : {}),
        ...(r.idempotencyKey ? { "idempotency-key": r.idempotencyKey } : {}),
      },
      body: form ?? (r.body === undefined ? undefined : JSON.stringify(r.body)),
      signal: r.signal ? AbortSignal.any([r.signal, timeout]) : timeout,
      redirect: "error",
      cache: r.cache ?? "no-store",
    });
  } catch (err) {
    throw new CorsacError(0, "Corsac did not answer", err instanceof Error ? err.message : String(err));
  }
}

const recipient = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  /** Corsac's role: `signer`, `approver`, `viewer` or `cc`. */
  role: z.string(),
  /** Only a template's placeholders carry a role name: Corsac clears it on the documents it makes from one. */
  roleName: z.string().nullable(),
  completedAt: z.string().nullable(),
  declinedAt: z.string().nullable(),
});
// `value`: what the box holds, as Corsac answers it to the document's owner.
const field = z.object({ id: z.string(), recipientId: z.string(), type: z.string(), page: z.number(), label: z.string().nullable(), readOnly: z.boolean(), required: z.boolean().optional(), value: z.string().nullable().optional() });

/** A document or a template as Corsac answers it. A page of a list carries no fields. */
export const corsacDocumentSchema = z.object({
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
  /** The answer to a send: false when that Corsac sends no mail, so nobody was emailed their link. */
  emailed: z.boolean().optional(),
});
export type CorsacDocument = z.infer<typeof corsacDocumentSchema>;

/** Whose key it is (`GET /me`): the link's agent, or a person whose key was pasted in its place. */
export const corsacIdentitySchema = z.object({ id: z.string(), name: z.string(), email: z.string(), kind: z.enum(["person", "agent"]), role: z.string() });
export type CorsacIdentity = z.infer<typeof corsacIdentitySchema>;

const templatePageSchema = z.object({ data: z.array(corsacDocumentSchema), nextCursor: z.string().nullable() });

/** A signing link is only ever an http(s) page, since a person is sent to it. */
const webPage = z
  .string()
  .url()
  .refine((u) => /^https?:$/.test(new URL(u).protocol), "not a web page");

/** What a draft is made from: every role of the template bound once, and its text boxes filled. */
export interface CorsacInstantiate {
  title?: string;
  bindings: Array<{ roleName: string; name: string; email: string }>;
  /** Keyed by the TEMPLATE's field ids. `readOnly` needs a value, and Corsac refuses it on a required field. */
  prefill?: Record<string, { value: string; readOnly?: boolean }>;
  /** The record this document is for. Corsac keeps it only to draw a link back to it on its document page. */
  source?: { app: AppId; kind: string; id: string };
}

function refusalOf(status: number, json: unknown): CorsacError {
  const p = (json ?? {}) as { title?: unknown; detail?: unknown };
  return new CorsacError(status, typeof p.title === "string" ? p.title : `HTTP ${status}`, typeof p.detail === "string" ? p.detail.slice(0, 300) : null);
}

/**
 * The client a product binds once, with its app id (its name is what a misread answer is worded with). `timeoutMs` is
 * the deadline of a call that names none, read at each call; unset, {@link CORSAC_TIMEOUT_MS}. `cache` is every call's.
 */
export function corsacClient(app: AppId, options: { timeoutMs?: () => number; cache?: RequestCache } = {}) {
  const reader = SUITE_APPS.find((a) => a.id === app)?.name ?? app;
  const within = <R extends CorsacRequest>(r: R): R => ({ cache: options.cache, ...r, timeoutMs: r.timeoutMs ?? options.timeoutMs?.() });

  /** One call read as JSON; a refusal is thrown with Corsac's own words. */
  async function ask(conn: CorsacConnection, call: CorsacCall, r: CorsacRequest): Promise<unknown> {
    const res = await corsacRequest(conn, call, within(r));
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* A body that is not JSON is answered by its status below. */
    }
    if (!res.ok) throw refusalOf(res.status, json);
    return json;
  }

  function parsed<T>(schema: z.ZodType<T>, value: unknown, call: CorsacCall): T {
    const out = schema.safeParse(value);
    if (!out.success) throw new CorsacError(0, `Corsac's answer to ${call} is not the shape ${reader} knows`, out.error.issues[0]?.message ?? null);
    return out.data;
  }

  return {
    /** Whose key the caller holds: the link's agent, or a person whose key should be replaced. */
    whoAmI: async (conn: CorsacConnection, a: CorsacAsk = {}): Promise<CorsacIdentity> => parsed(corsacIdentitySchema, await ask(conn, "me", a), "me"),

    /** One page of the templates the key may see: its own, and every one the organisation shares. Test templates included. */
    templatePage: async (conn: CorsacConnection, cursor: string | null, a: CorsacAsk = {}): Promise<{ data: CorsacDocument[]; nextCursor: string | null }> =>
      parsed(templatePageSchema, await ask(conn, "listTemplates", { ...a, query: { limit: "100", include_test: "true", ...(cursor ? { cursor } : {}) } }), "listTemplates"),

    /** A template with its roles and fields. */
    getTemplate: async (conn: CorsacConnection, id: string, a: CorsacAsk = {}): Promise<CorsacDocument> => parsed(corsacDocumentSchema, await ask(conn, "getTemplate", { ...a, id }), "getTemplate"),

    /** A draft made from a template, every role bound and its fields prefilled; the draft is the key's own. */
    instantiate: async (conn: CorsacConnection, templateId: string, body: CorsacInstantiate, a: CorsacAsk = {}): Promise<CorsacDocument> =>
      parsed(corsacDocumentSchema, await ask(conn, "instantiate", { ...a, id: templateId, body }), "instantiate"),

    /** Sends a draft: Corsac mails each signer their link. */
    send: async (conn: CorsacConnection, documentId: string, body: { signersMayDelegate: boolean }, a: CorsacAsk = {}): Promise<CorsacDocument> =>
      parsed(corsacDocumentSchema, await ask(conn, "send", { ...a, id: documentId, body }), "send"),

    /** A document the key made, with its recipients. Another's answers 404. */
    getDocument: async (conn: CorsacConnection, documentId: string, a: CorsacAsk = {}): Promise<CorsacDocument> =>
      parsed(corsacDocumentSchema, await ask(conn, "getDocument", { ...a, id: documentId }), "getDocument"),

    /** Voids a draft or a document out for signature; Corsac tells its signers. */
    voidDocument: async (conn: CorsacConnection, documentId: string, reason: string, a: CorsacAsk = {}): Promise<void> => {
      await ask(conn, "voidDocument", { ...a, id: documentId, body: { reason } });
    },

    /** Deletes a draft the key made (one never sent). */
    deleteDraft: async (conn: CorsacConnection, documentId: string, a: CorsacAsk = {}): Promise<void> => {
      await ask(conn, "deleteDraft", { ...a, id: documentId });
    },

    /** The link a signer signs at, live only while the document is out for signature. Never kept, never logged. */
    signingUrl: async (conn: CorsacConnection, recipientId: string, a: CorsacAsk = {}): Promise<string> =>
      parsed(z.object({ url: webPage }), await ask(conn, "signingUrl", { ...a, id: recipientId }), "signingUrl").url,

    /**
     * The sealed PDF of a document the key made (its latest revision), at most `maxBytes`: a larger one is refused
     * before it is all read. Another's document answers 404, one not sealed yet 409, both as a `CorsacError`.
     */
    downloadSigned: async (conn: CorsacConnection, documentId: string, a: CorsacAsk & { maxBytes: number }): Promise<Uint8Array> => {
      const res = await corsacRequest(conn, "download", within({ ...a, id: documentId, accept: "application/pdf" }));
      if (!res.ok) throw refusalOf(res.status, await res.json().catch(() => null));
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > a.maxBytes) {
        await res.body?.cancel();
        throw new CorsacError(413, `The signed copy is larger than ${reader} takes for one file`, null);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > a.maxBytes) throw new CorsacError(413, `The signed copy is larger than ${reader} takes for one file`, null);
      if (bytes.length === 0) throw new CorsacError(502, "Corsac sent an empty signed copy", null);
      return bytes;
    },
  };
}
