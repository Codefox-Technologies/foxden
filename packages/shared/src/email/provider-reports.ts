/**
 * What a mail provider says happened to a message, from its signed webhook.
 * - No secret: 503, so the provider retries until the box is set up.
 * - A bad or stale signature: 401, and nothing is read from the body.
 * - An authentic body of no use here (an unknown event, not JSON): 202 `{ ignored: true }`; a non-2xx would only
 * make the provider retry for days.
 * - A product that throws: 500, so the provider retries.
 */

import { verifySvixSignature } from "../contracts/svix.ts";

/**
 * Every other event type is acknowledged and dropped. `sent`: the provider accepted the message. `rejected`: it
 * took the message and did not send it. `unsubscribed`: the reader unsubscribed through the provider.
 */
const PROVIDER_REPORT_TYPES = ["sent", "delivered", "bounced", "complained", "delivery_delayed", "opened", "clicked", "rejected", "unsubscribed"] as const;
type ProviderReportType = (typeof PROVIDER_REPORT_TYPES)[number];

/** Who sent a report: a provider's webhook, or the bounce mailbox a product reads itself. */
export type ReportSource = "resend" | "ses" | "postmark" | "sendgrid" | "mailbox";

interface ReportBase {
  /** The provider that sent it. */
  provider: ReportSource;
  /** The webhook delivery's own id (`svix-id`): the same report sent twice has the same one. */
  deliveryId: string;
  /** The provider's id for the message (`SendResult.messageId` at send time), or null when the event carries none. */
  messageId: string | null;
  /** The tags the message was sent with, echoed back by the provider, by name. */
  tags: Record<string, string>;
  /** The addresses the message was sent to, as the provider names them. */
  to: string[];
  /** When it happened, by the provider's clock; the time the report arrived when it gave none. */
  at: Date;
}

/**
 * `hard`: the address does not take mail. `soft`: try again later. `blocked`: the receiver refused the sender, so
 * it is never counted against the address. Null: the provider did not say.
 */
export type BounceKind = "hard" | "soft" | "blocked" | null;

export type ProviderReport =
  | (ReportBase & { type: "delivered" })
  | (ReportBase & {
      type: "bounced";
      bounce: BounceKind;
      /** The provider's own word for the kind (`Permanent`), for a product whose record quotes it. */
      bounceType?: string | null;
      /** The receiving server's reason, at most `MAX_DETAIL` characters, for a person who looks into it. */
      detail: string | null;
      /** The provider's or the server's code for it (`5.1.1`, `OnAccountSuppressionList`, `406`), when it gave one. */
      code?: string | null;
    })
  | (ReportBase & { type: "complained" })
  | (ReportBase & { type: "delivery_delayed" })
  | (ReportBase & { type: "opened" })
  | (ReportBase & { type: "clicked"; link: string | null })
  | (ReportBase & { type: "sent" })
  | (ReportBase & { type: "rejected"; detail: string | null })
  | (ReportBase & { type: "unsubscribed"; detail: string | null });

/** How much of a bounce's reason a report keeps. */
export const MAX_DETAIL = 300;

/** Resend's event names, mapped to the kinds above. */
const RESEND_TYPES: Record<string, ProviderReportType> = {
  "email.sent": "sent",
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.delivery_delayed": "delivery_delayed",
  "email.opened": "opened",
  "email.clicked": "clicked",
};

/** Resend's bounce types. `Undetermined` and anything else is null: the provider did not say which. */
export function bounceKind(type: unknown): BounceKind {
  if (type === "Permanent") return "hard";
  if (type === "Transient" || type === "Temporary") return "soft";
  return null;
}

/** Tags as sent (`{ name, value }[]`) or as Resend echoes them (an object), by name. */
function reportTags(tags: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(tags)) {
    for (const t of tags) {
      const tag = t as { name?: unknown; value?: unknown };
      if (typeof tag?.name === "string" && typeof tag.value === "string") out[tag.name] = tag.value;
    }
  } else if (tags && typeof tags === "object") {
    for (const [k, v] of Object.entries(tags)) if (typeof v === "string") out[k] = v;
  }
  return out;
}

function addresses(to: unknown): string[] {
  if (typeof to === "string") return [to];
  if (Array.isArray(to)) return to.filter((x): x is string => typeof x === "string");
  return [];
}

function when(...candidates: unknown[]): Date | null {
  for (const c of candidates) {
    if (typeof c !== "string" || !c) continue;
    const d = new Date(c);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

/**
 * Null for an event type this file does not hear, or a body that is not an event. `deliveryId` is the `svix-id`;
 * `now` stands in for an event that carries no time.
 */
export function parseResendReport(body: unknown, deliveryId: string, now: Date = new Date()): ProviderReport | null {
  if (!body || typeof body !== "object") return null;
  const event = body as { type?: unknown; created_at?: unknown; data?: unknown };
  const type = typeof event.type === "string" ? RESEND_TYPES[event.type] : undefined;
  if (!type) return null;
  const data = (event.data && typeof event.data === "object" ? event.data : {}) as Record<string, unknown>;
  const base: ReportBase = {
    provider: "resend",
    deliveryId,
    messageId: typeof data.email_id === "string" && data.email_id ? data.email_id : null,
    tags: reportTags(data.tags),
    to: addresses(data.to),
    at: when(event.created_at, data.created_at) ?? now,
  };
  switch (type) {
    case "bounced": {
      const bounce = (data.bounce && typeof data.bounce === "object" ? data.bounce : {}) as { type?: unknown; message?: unknown };
      const detail = typeof bounce.message === "string" && bounce.message.trim() ? bounce.message.trim().slice(0, MAX_DETAIL) : null;
      return { ...base, type, bounce: bounceKind(bounce.type), bounceType: typeof bounce.type === "string" ? bounce.type : null, detail };
    }
    case "clicked": {
      const click = (data.click && typeof data.click === "object" ? data.click : {}) as { link?: unknown };
      return { ...base, type, link: typeof click.link === "string" && click.link ? click.link : null };
    }
    case "sent":
    case "delivered":
    case "complained":
    case "delivery_delayed":
    case "opened":
      return { ...base, type };
    default:
      return null;
  }
}

/** A provider's words for a report, kept short (`MAX_DETAIL`), or null. */
export function reportDetail(words: unknown): string | null {
  return typeof words === "string" && words.trim() ? words.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL) : null;
}

/** A `Request`'s `Headers` is one. */
export interface ReportHeaders {
  get(name: string): string | null;
}

/** A status and a small JSON body with no detail in it. */
export interface ReportAnswer {
  status: 200 | 202 | 401 | 500 | 503;
  body: { ok: true } | { ignored: true } | { error: string };
}

/** Hands each report on; a throw is a 500 so the provider sends it again. */
export async function handOn(reports: ProviderReport[], onReport: (report: ProviderReport) => Promise<void>): Promise<ReportAnswer> {
  if (reports.length === 0) return { status: 202, body: { ignored: true } };
  for (const report of reports) {
    try {
      await onReport(report);
    } catch (err) {
      console.error(`[mail reports] ${report.provider} ${report.type} ${report.messageId ?? "(no id)"} could not be recorded:`, err instanceof Error ? err.message : err);
      return { status: 500, body: { error: "could not record the report" } };
    }
  }
  return { status: 200, body: { ok: true } };
}

interface ProviderReportInput {
  /** The body exactly as it arrived: the signature is over these bytes, never a re-serialisation. */
  rawBody: string;
  headers: ReportHeaders;
  /** The webhook's signing secret (`whsec_...`). Null or blank: the ingest is not set up. */
  secret: string | null | undefined;
  /** What the product does with a report. A throw is a 500, so the provider sends it again. */
  onReport: (report: ProviderReport) => Promise<void>;
  /** For tests: the clock the signature's replay window is judged by. */
  nowMs?: number;
}

/** A status and a small JSON body with no detail in it. */
interface ProviderReportAnswer {
  status: 200 | 202 | 401 | 500 | 503;
  body: { ok: true } | { ignored: true } | { error: string };
}

/** Verify, read and hand on one report. */
export async function handleProviderReport(input: ProviderReportInput): Promise<ProviderReportAnswer> {
  const secret = input.secret?.trim();
  if (!secret) return { status: 503, body: { error: "mail reports are not set up" } };
  const deliveryId = input.headers.get("svix-id");
  const signed = verifySvixSignature(
    { id: deliveryId, timestamp: input.headers.get("svix-timestamp"), signatures: input.headers.get("svix-signature") },
    input.rawBody,
    secret,
    input.nowMs,
  );
  if (!signed || !deliveryId) return { status: 401, body: { error: "invalid signature" } };

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.rawBody);
  } catch {
    return { status: 202, body: { ignored: true } };
  }
  const report = parseResendReport(parsed, deliveryId, new Date(input.nowMs ?? Date.now()));
  if (!report) return { status: 202, body: { ignored: true } };
  try {
    await input.onReport(report);
  } catch (err) {
    console.error(`[mail reports] ${report.type} ${report.messageId ?? "(no id)"} could not be recorded:`, err instanceof Error ? err.message : err);
    return { status: 500, body: { error: "could not record the report" } };
  }
  return { status: 200, body: { ok: true } };
}

/** `handleProviderReport` as a route handler's whole body: `POST(req) { return providerReportResponse(req, {...}) }`. */
export async function providerReportResponse(
  req: Request,
  opts: Omit<ProviderReportInput, "rawBody" | "headers">,
): Promise<Response> {
  const answer = await handleProviderReport({ ...opts, rawBody: await req.text(), headers: req.headers });
  return Response.json(answer.body, { status: answer.status, headers: { "cache-control": "no-store" } });
}
