/**
 * The suite's one Resend driver.
 * - A timeout, always: a hung provider must not hold a request or a worker.
 * - `Idempotency-Key` when the caller has one: Resend drops a second request with the same key for 24 hours.
 * - The provider's words are cut to `MAX_ERROR_TEXT` and are for a log; a caller never renders them.
 * - Every mail goes through `finishMail` here.
 * `findResendDomain` needs a key that may read domains; for a key made to send only, `isSendOnlyKey` is true and
 * the caller reads DNS itself.
 */

import { defaultReplyTo, finishMail } from "./envelope.ts";
import type { ResendClientLike, ResendMailOptions } from "./transport.ts";

export const RESEND_API = "https://api.resend.com";
export const DEFAULT_RESEND_TIMEOUT_MS = 15_000;
/** How much of a refusal's body an error keeps: enough to read the reason, never a whole page of HTML. */
export const MAX_ERROR_TEXT = 300;

export interface ResendAttachment {
  filename: string;
  /** Bytes, or text already in base64. */
  content: Uint8Array | string;
}

/** Resend's `POST /emails` body, in the API's own field names. */
export interface ResendEmail {
  from: string;
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  reply_to?: string | string[];
  headers?: Record<string, string>;
  tags?: { name: string; value: string }[];
  attachments?: ResendAttachment[];
}

export interface ResendSendOptions {
  apiKey: string;
  /** The API's base URL, for a stand-in in tests. Defaults to `RESEND_API`. */
  apiUrl?: string;
  /** Sent as `Idempotency-Key`; omit when the send has no natural key (a person pressing Send). */
  idempotencyKey?: string;
  /** Defaults to `DEFAULT_RESEND_TIMEOUT_MS`. */
  timeoutMs?: number;
  fetcher?: typeof fetch;
  /** A person wrote and sent this mail, so it leaves without the automatic-mail headers (`finishMail`). */
  byPerson?: boolean;
}

/** A refusal (`status` set) or a failure to reach Resend at all (`status` undefined). */
export class ResendError extends Error {
  /** The HTTP status Resend answered with; undefined when no answer arrived (network, timeout). */
  readonly status: number | undefined;
  /** At most `MAX_ERROR_TEXT` characters of the answer's body, for an operator. */
  readonly body: string;
  constructor(message: string, status: number | undefined, body: string) {
    super(message);
    this.name = "ResendError";
    this.status = status;
    this.body = body;
  }
  /** The API's own `message` (or `name`) from a JSON refusal, when it gave one. */
  get providerMessage(): string | undefined {
    try {
      const json = JSON.parse(this.body) as { message?: unknown; name?: unknown };
      if (typeof json.message === "string" && json.message) return json.message;
      if (typeof json.name === "string" && json.name) return json.name;
    } catch {
      /* not JSON, or cut short */
    }
    return undefined;
  }
}

function base64(content: Uint8Array | string): string {
  return typeof content === "string" ? content : Buffer.from(content).toString("base64");
}

/** Send one mail; resolves with Resend's id, or throws `ResendError`. */
export async function sendResendEmail(email: ResendEmail, opts: ResendSendOptions): Promise<{ id: string }> {
  const fetcher = opts.fetcher ?? fetch;
  const url = `${(opts.apiUrl ?? RESEND_API).replace(/\/+$/, "")}/emails`;
  const { attachments, ...rest } = finishMail(email, { byPerson: opts.byPerson });
  const replyTo = rest.reply_to ?? defaultReplyTo(opts.byPerson);
  const body = {
    ...rest,
    ...(replyTo ? { reply_to: replyTo } : {}),
    ...(attachments?.length
      ? { attachments: attachments.map((a) => ({ filename: a.filename, content: base64(a.content) })) }
      : {}),
  };
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${opts.apiKey}`,
        "content-type": "application/json",
        ...(opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ResendError(error instanceof Error ? error.message : String(error), undefined, "");
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, MAX_ERROR_TEXT);
    throw new ResendError(`resend answered ${response.status}: ${text}`, response.status, text);
  }
  const json = (await response.json().catch(() => ({}))) as { id?: unknown };
  return { id: typeof json.id === "string" ? json.id : "" };
}

/**
 * The SDK's `{ data, error }` shape, for `createMailTransport`. A refusal resolves as `error`; only a programming
 * error throws.
 */
export function resendFetchClient(
  apiKey: string,
  opts: Omit<ResendSendOptions, "apiKey" | "idempotencyKey" | "byPerson"> = {},
): ResendClientLike {
  return {
    emails: {
      send: async (payload: ResendMailOptions, options?: { idempotencyKey?: string }) => {
        try {
          const { byPerson, ...email } = payload;
          const { id } = await sendResendEmail(email, { ...opts, apiKey, byPerson, idempotencyKey: options?.idempotencyKey });
          return { data: { id }, error: null };
        } catch (error) {
          if (!(error instanceof ResendError)) throw error;
          return { data: null, error: { message: error.providerMessage ?? error.message } };
        }
      },
    },
  };
}

/** In the API's own fields. */
interface ResendDomainRecord {
  /** What the record is for: `SPF`, `DKIM`, `Tracking`, `Receiving`. */
  record: string;
  /** The host name, relative to the domain (`send`, `resend._domainkey`) or whole. */
  name: string;
  /** `TXT`, `MX`, `CNAME`. */
  type: string;
  value: string;
  /** Resend's word for it: `not_started`, `pending`, `verified`, `failed`, `temporary_failure`. */
  status: string;
  priority?: number;
}

export interface ResendDomain {
  id: string;
  name: string;
  /** `not_started`, `pending`, `verified`, `partially_verified`, `partially_failed`, `failed`, `temporary_failure`. */
  status: string;
  records: ResendDomainRecord[];
}

type ResendReadOptions = Omit<ResendSendOptions, "idempotencyKey" | "byPerson">;

async function resendGet(path: string, opts: ResendReadOptions): Promise<unknown> {
  const fetcher = opts.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(`${(opts.apiUrl ?? RESEND_API).replace(/\/+$/, "")}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ResendError(error instanceof Error ? error.message : String(error), undefined, "");
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, MAX_ERROR_TEXT);
    throw new ResendError(`resend answered ${response.status}: ${text}`, response.status, text);
  }
  return response.json().catch(() => ({}));
}

/**
 * Null when this account has no such domain. Throws `ResendError`: `isSendOnlyKey` tells a key that may only send
 * from any other refusal.
 */
export async function findResendDomain(name: string, opts: ResendReadOptions): Promise<ResendDomain | null> {
  const wanted = name.trim().toLowerCase();
  const list = (await resendGet("/domains", opts)) as { data?: Array<{ id?: unknown; name?: unknown }> };
  const hit = (list.data ?? []).find((d) => typeof d.name === "string" && d.name.toLowerCase() === wanted);
  if (!hit || typeof hit.id !== "string") return null;
  const one = (await resendGet(`/domains/${encodeURIComponent(hit.id)}`, opts)) as {
    id?: unknown;
    name?: unknown;
    status?: unknown;
    records?: unknown;
  };
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const records = Array.isArray(one.records) ? one.records : [];
  return {
    id: hit.id,
    name: text(one.name) || wanted,
    status: text(one.status),
    records: records.map((r: Record<string, unknown>) => ({
      record: text(r.record),
      name: text(r.name),
      type: text(r.type),
      value: text(r.value),
      status: text(r.status),
      ...(typeof r.priority === "number" ? { priority: r.priority } : {}),
    })),
  };
}

/** A refusal because the key may only send (Resend's `restricted_api_key`), not because anything is wrong. */
export function isSendOnlyKey(error: unknown): boolean {
  if (!(error instanceof ResendError) || (error.status !== 401 && error.status !== 403)) return false;
  try {
    return (JSON.parse(error.body) as { name?: unknown }).name === "restricted_api_key";
  } catch {
    return false;
  }
}
