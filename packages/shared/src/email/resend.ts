/**
 * Resend over its REST API with `fetch`: the suite's one Resend driver.
 *
 * Six products had written this POST by hand (Arctic, Admin, Communications, Library) or reached for the SDK
 * (Fennec, Corsac, Pampas, Pulse through its SMTP bridge) for what is one request. They agreed on the request
 * and disagreed on everything around it: one set a timeout and three did not, two sent an `Idempotency-Key`,
 * one kept 300 characters of the provider's answer and another kept the whole body. This file is those
 * decisions made once:
 *
 * - **A timeout, always** (15 s by default). A hung provider must not hold a request, or a worker, open.
 * - **`Idempotency-Key` when the caller has one.** Resend drops a second request with the same key for 24
 *   hours, so a send that went out before its process died is not sent twice when a job retries it.
 * - **The provider's words are kept short and kept out of the person's sight.** `ResendError` carries the
 *   status and at most `MAX_ERROR_TEXT` characters of the body, for a server log or a job's last error.
 *   A caller never renders it.
 * - **Attachments go as base64**, the API's spelling (the SDK did this conversion silently).
 * - **Every mail is finished first** (`finishMail`, `./envelope.ts`): a subject on one line, a text part, and
 *   the headers that say a machine sent it. No caller has to remember any of it.
 *
 * `resendFetchClient` wraps the same call in the `ResendClientLike` shape `createMailTransport` takes, so a
 * product on the transport needs no SDK either. No `process.env` here: the key and options are arguments.
 */

import { finishMail } from "./envelope.ts";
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
  const body = {
    ...rest,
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
 * `sendResendEmail` in the SDK's `{ data, error }` shape, for `createMailTransport`'s `resendFactory`.
 * A refusal resolves as `error` (as the SDK's does); only a programming error would throw.
 */
export function resendFetchClient(
  apiKey: string,
  opts: Omit<ResendSendOptions, "apiKey" | "idempotencyKey" | "byPerson"> = {},
): ResendClientLike {
  return {
    emails: {
      send: async (payload: ResendMailOptions) => {
        try {
          const { byPerson, ...email } = payload;
          const { id } = await sendResendEmail(email, { ...opts, apiKey, byPerson });
          return { data: { id }, error: null };
        } catch (error) {
          if (!(error instanceof ResendError)) throw error;
          return { data: null, error: { message: error.providerMessage ?? error.message } };
        }
      },
    },
  };
}
