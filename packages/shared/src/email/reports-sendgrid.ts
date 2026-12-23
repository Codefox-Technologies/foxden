/**
 * SendGrid signs each post with ECDSA over the timestamp followed by the raw body. No public key set: 503, so
 * SendGrid keeps trying. A signature that does not verify, or a timestamp more than five minutes off: 401, nothing
 * read, so a body seen once cannot be replayed.
 * The delivery id is `sg_event_id`, the tags the message's unique arguments, the message id the `smtp-id`. A
 * product that fails on one event gets a 500 and SendGrid sends the whole post again; the ids drop repeats.
 */

import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { handOn, reportDetail, type ProviderReport, type ReportAnswer, type ReportHeaders } from "./provider-reports.ts";

export const SENDGRID_WINDOW_SECONDS = 300;

export interface SendgridReportInput {
  rawBody: string;
  headers: ReportHeaders;
  /** The verification key SendGrid shows (base64 of the DER public key), or a PEM; null: not set up. */
  publicKey: string | null | undefined;
  onReport: (report: ProviderReport) => Promise<void>;
  nowMs?: number;
}

/** Null when it is not a public key. */
export function sendgridKey(raw: string): KeyObject | null {
  const text = raw.trim();
  try {
    if (text.startsWith("-----BEGIN")) return createPublicKey(text);
    return createPublicKey({ key: Buffer.from(text.replace(/\s+/g, ""), "base64"), format: "der", type: "spki" });
  } catch {
    return null;
  }
}

/** Whether SendGrid signed `timestamp` + `rawBody` with this key. */
export function sendgridSigned(rawBody: string, timestamp: string, signature: string, key: KeyObject): boolean {
  try {
    return verify("sha256", Buffer.from(timestamp + rawBody, "utf8"), { key, dsaEncoding: "der" }, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

/** SendGrid's own fields on an event: everything else at the top level is a unique argument the message carried. */
const STANDARD = new Set([
  "email", "timestamp", "event", "sg_event_id", "sg_message_id", "smtp-id", "ip", "useragent", "url", "url_offset", "reason", "status", "response",
  "type", "category", "tls", "cert_err", "attempt", "bounce_classification", "asm_group_id", "marketing_campaign_id", "marketing_campaign_name",
  "sg_machine_open", "sg_content_type", "pool", "send_at", "unique_args",
]);

function tagsOf(e: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const nested = e.unique_args && typeof e.unique_args === "object" ? (e.unique_args as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries({ ...e, ...nested })) if (!STANDARD.has(k) && typeof v === "string") out[k] = v;
  return out;
}

const messageIdOf = (e: Record<string, unknown>): string | null => {
  const smtp = typeof e["smtp-id"] === "string" ? e["smtp-id"].trim().replace(/^<|>$/g, "") : "";
  if (smtp) return smtp;
  return typeof e.sg_message_id === "string" && e.sg_message_id ? e.sg_message_id : null;
};

/** One event, read: its report, or null for an event this file does not use (processed, group resubscribe). */
export function parseSendgridEvent(event: unknown, now: Date): ProviderReport | null {
  const e = event && typeof event === "object" ? (event as Record<string, unknown>) : {};
  const id = typeof e.sg_event_id === "string" ? e.sg_event_id : null;
  const to = typeof e.email === "string" ? [e.email] : [];
  if (!id) return null;
  const at = typeof e.timestamp === "number" ? new Date(e.timestamp * 1000) : now;
  const base = { provider: "sendgrid" as const, deliveryId: id, messageId: messageIdOf(e), tags: tagsOf(e), to, at };
  switch (e.event) {
    case "processed":
      return { ...base, type: "sent" };
    case "delivered":
      return { ...base, type: "delivered" };
    case "bounce":
      return { ...base, type: "bounced", bounce: e.type === "blocked" ? "blocked" : "hard", detail: reportDetail(e.reason), code: typeof e.status === "string" ? e.status : null };
    case "blocked":
      return { ...base, type: "bounced", bounce: "blocked", detail: reportDetail(e.reason), code: typeof e.status === "string" ? e.status : null };
    case "dropped":
      return { ...base, type: "rejected", detail: reportDetail(e.reason) };
    case "deferred":
      return { ...base, type: "delivery_delayed" };
    case "spamreport":
      return { ...base, type: "complained" };
    case "unsubscribe":
    case "group_unsubscribe":
      return { ...base, type: "unsubscribed", detail: "The reader unsubscribed through SendGrid." };
    case "open":
      return { ...base, type: "opened" };
    case "click":
      return { ...base, type: "clicked", link: typeof e.url === "string" ? e.url : null };
    default:
      return null;
  }
}

/** Verify, read and hand on one SendGrid post. */
export async function handleSendgridReport(input: SendgridReportInput): Promise<ReportAnswer> {
  const raw = input.publicKey?.trim();
  const key = raw ? sendgridKey(raw) : null;
  if (!key) return { status: 503, body: { error: "mail reports are not set up" } };
  const signature = input.headers.get("x-twilio-email-event-webhook-signature");
  const timestamp = input.headers.get("x-twilio-email-event-webhook-timestamp");
  const nowS = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (!signature || !timestamp || !/^\d+$/.test(timestamp) || Math.abs(nowS - Number(timestamp)) > SENDGRID_WINDOW_SECONDS) return { status: 401, body: { error: "invalid signature" } };
  if (!sendgridSigned(input.rawBody, timestamp, signature, key)) return { status: 401, body: { error: "invalid signature" } };
  let events: unknown;
  try {
    events = JSON.parse(input.rawBody);
  } catch {
    return { status: 202, body: { ignored: true } };
  }
  const now = new Date(input.nowMs ?? Date.now());
  const reports = (Array.isArray(events) ? events : []).map((e) => parseSendgridEvent(e, now)).filter((r): r is ProviderReport => r !== null);
  return handOn(reports, input.onReport);
}
