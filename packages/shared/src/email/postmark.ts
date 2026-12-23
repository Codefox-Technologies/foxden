/**
 * Postmark over its REST API. Postmark's own open and link tracking stay off.
 * - The server's API tokens come back in `GET /server` and are never kept.
 * - Metadata over Postmark's limits (ten fields, names of 20 characters, values of 80) is refused with a
 * `RangeError` before a request leaves.
 * - A refusal is a `ProviderSendError` with Postmark's `ErrorCode`: 10 the token, 300 an invalid request, 406 an
 * inactive recipient, 412 and 413 the account not yet approved, 1235 and 1236 the stream.
 * - Postmark has no idempotency key: a send it may have taken is never sent again here.
 */

import { finishMail } from "./envelope.ts";
import { answerText, ProviderSendError, unanswered, type ProviderMail } from "./provider-error.ts";

export const POSTMARK_API = "https://api.postmarkapp.com";
export const DEFAULT_POSTMARK_TIMEOUT_MS = 15_000;
export const POSTMARK_METADATA = { fields: 10, name: 20, value: 80 } as const;

export interface PostmarkOptions {
  /** The server API token. */
  token: string;
  baseUrl?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export interface PostmarkSendOptions extends PostmarkOptions {
  /** The message stream's id (`broadcast`). */
  stream: string;
  metadata?: Record<string, string>;
  tag?: string;
}

/** Refuses metadata Postmark would refuse, before anything leaves. */
export function checkPostmarkMetadata(metadata: Record<string, string>): void {
  const entries = Object.entries(metadata);
  if (entries.length > POSTMARK_METADATA.fields) throw new RangeError(`Postmark takes at most ${POSTMARK_METADATA.fields} metadata fields; this message has ${entries.length}.`);
  for (const [name, value] of entries) {
    if (!name || name.length > POSTMARK_METADATA.name) throw new RangeError(`A Postmark metadata name is 1 to ${POSTMARK_METADATA.name} characters: "${name.slice(0, 40)}".`);
    if (typeof value !== "string" || value.length > POSTMARK_METADATA.value) throw new RangeError(`Postmark metadata "${name}" is longer than ${POSTMARK_METADATA.value} characters.`);
  }
}

async function call(method: "GET" | "POST", path: string, body: string | undefined, opts: PostmarkOptions): Promise<Record<string, unknown>> {
  const url = `${(opts.baseUrl ?? POSTMARK_API).replace(/\/+$/, "")}${path}`;
  let response: Response;
  try {
    response = await (opts.fetcher ?? fetch)(url, {
      method,
      headers: { accept: "application/json", "x-postmark-server-token": opts.token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_POSTMARK_TIMEOUT_MS),
    });
  } catch (error) {
    throw unanswered("postmark", error);
  }
  const text = await answerText(response);
  let json: Record<string, unknown> = {};
  try {
    const parsed = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === "object") json = parsed as Record<string, unknown>;
  } catch {
    /* not JSON: an outage page */
  }
  const code = typeof json.ErrorCode === "number" ? json.ErrorCode : null;
  if (!response.ok || (code !== null && code !== 0)) {
    const words = typeof json.Message === "string" ? json.Message : text;
    throw new ProviderSendError({ provider: "postmark", status: response.status, code: code === null ? null : String(code), providerMessage: words || `HTTP ${response.status}`, reached: true });
  }
  return json;
}

/** The `POST /email` body, exactly as it goes (a test reads it). */
export function postmarkSendBody(mail: ProviderMail, opts: Pick<PostmarkSendOptions, "stream" | "metadata" | "tag">): Record<string, unknown> {
  if (opts.metadata) checkPostmarkMetadata(opts.metadata);
  const finished = finishMail(mail, { byPerson: mail.byPerson });
  return {
    From: mail.from,
    To: mail.to,
    Subject: finished.subject,
    HtmlBody: finished.html,
    TextBody: finished.text,
    ...(mail.replyTo ? { ReplyTo: mail.replyTo } : {}),
    Headers: Object.entries(finished.headers).map(([Name, Value]) => ({ Name, Value })),
    ...(opts.tag ? { Tag: opts.tag } : {}),
    ...(opts.metadata && Object.keys(opts.metadata).length ? { Metadata: opts.metadata } : {}),
    MessageStream: opts.stream,
    TrackOpens: false,
    TrackLinks: "None",
  };
}

/** Sends one message; resolves with Postmark's `MessageID`, or throws `ProviderSendError`. */
export async function sendPostmarkEmail(mail: ProviderMail, opts: PostmarkSendOptions): Promise<{ messageId: string }> {
  const json = await call("POST", "/email", JSON.stringify(postmarkSendBody(mail, opts)), opts);
  return { messageId: typeof json.MessageID === "string" ? json.MessageID : "" };
}

export interface PostmarkServer {
  id: number | null;
  name: string | null;
  /** `Live` or `Sandbox`. */
  deliveryType: string | null;
}

/** `GET /server`: whether the token works, and the server it opens. Its API tokens are never read. */
export async function postmarkServer(opts: PostmarkOptions): Promise<PostmarkServer> {
  const json = await call("GET", "/server", undefined, opts);
  return {
    id: typeof json.ID === "number" ? json.ID : null,
    name: typeof json.Name === "string" ? json.Name : null,
    deliveryType: typeof json.DeliveryType === "string" ? json.DeliveryType : null,
  };
}

export interface PostmarkStream {
  id: string;
  /** `Broadcasts`, `Transactional` or `Inbound`. */
  type: string | null;
  /** `Postmark` (Postmark adds its own unsubscribe link and header) or `Custom` (the sender's own, Postmark's approval). */
  unsubscribeHandling: string | null;
  archived: boolean;
}

/** `GET /message-streams/{id}`, or null when the server has no such stream. */
export async function postmarkStream(streamId: string, opts: PostmarkOptions): Promise<PostmarkStream | null> {
  let json: Record<string, unknown>;
  try {
    json = await call("GET", `/message-streams/${encodeURIComponent(streamId)}`, undefined, opts);
  } catch (error) {
    if (error instanceof ProviderSendError && error.status === 404) return null;
    throw error;
  }
  const config = json.SubscriptionManagementConfiguration && typeof json.SubscriptionManagementConfiguration === "object" ? (json.SubscriptionManagementConfiguration as Record<string, unknown>) : {};
  return {
    id: typeof json.ID === "string" ? json.ID : streamId,
    type: typeof json.MessageStreamType === "string" ? json.MessageStreamType : null,
    unsubscribeHandling: typeof config.UnsubscribeHandlingType === "string" ? config.UnsubscribeHandlingType : null,
    archived: json.ArchivedAt !== null && json.ArchivedAt !== undefined,
  };
}
