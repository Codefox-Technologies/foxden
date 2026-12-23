/**
 * SES's reports through Amazon SNS. The trust boundary:
 * - The signature, over the documented fields in byte order, each `Key\nValue\n`. A body that fails is 401 and
 * nothing in it is read.
 * - The certificate's address: https, on the topic's own region's SNS host, ending `.pem`; anything else is 401
 * and never fetched.
 * - The pinned topic: SNS signs every topic with the same key, so a signature proves only that Amazon sent it. A
 * message for another topic is acknowledged (202) and not read, and its subscription never confirmed. With no
 * pinned topic: 503.
 * Raw message delivery must be off: the envelope is what is signed.
 */

import { createVerify } from "node:crypto";
import { handOn, MAX_DETAIL, reportDetail, type ProviderReport, type ReportAnswer, type ReportHeaders } from "./provider-reports.ts";

/** A port, so a product caches the certificate and a test serves its own. */
export interface SnsCertPort {
  get(url: string): Promise<string>;
}

/** Fetches the pinned topic's SubscribeURL once. */
export interface ConfirmPort {
  confirm(subscribeUrl: string): Promise<void>;
}

export interface SnsReportInput {
  rawBody: string;
  headers: ReportHeaders;
  /** The topic a person entered; null or blank: the reports are not set up. */
  topicArn: string | null | undefined;
  certs: SnsCertPort;
  confirm: ConfirmPort;
  onReport: (report: ProviderReport) => Promise<void>;
  /** Called once a subscription for the pinned topic is confirmed. */
  onConfirmed?: () => Promise<void>;
  nowMs?: number;
}

const TOPIC = /^arn:(aws|aws-cn|aws-us-gov):sns:([a-z]{2}(-gov)?-[a-z]+-\d):\d{12}:[A-Za-z0-9_-]{1,256}$/;

/**
 * `sns.<the topic's region>.amazonaws.com` (`.amazonaws.com.cn` in China). Any other host is refused, even one of
 * Amazon's: S3 serves buckets at `sns.s3.amazonaws.com`, and the certificate is what proves the signature.
 */
export function snsHostFor(topicArn: string): string | null {
  const m = TOPIC.exec(topicArn.trim());
  if (!m) return null;
  return `sns.${m[2]}.amazonaws.com${m[1] === "aws-cn" ? ".cn" : ""}`;
}

/** https, no user, password or port, exactly the topic's region's SNS host, and `.pem` for a certificate. */
export function awsSnsUrl(raw: unknown, pem: boolean, topicArn: string): URL | null {
  const host = snsHostFor(topicArn);
  if (typeof raw !== "string" || !host) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hostname !== host) return null;
  if (pem && !url.pathname.endsWith(".pem")) return null;
  return url;
}

const NOTIFICATION_FIELDS = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"] as const;
const CONFIRMATION_FIELDS = ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"] as const;

/** The string SNS signs: each field present, in this order, as `Key\nValue\n`. */
export function snsStringToSign(message: Record<string, unknown>): string | null {
  const fields = message.Type === "Notification" ? NOTIFICATION_FIELDS : message.Type === "SubscriptionConfirmation" || message.Type === "UnsubscribeConfirmation" ? CONFIRMATION_FIELDS : null;
  if (!fields) return null;
  let out = "";
  for (const key of fields) {
    const value = message[key];
    if (value === undefined || value === null) {
      if (key === "Subject") continue;
      return null;
    }
    if (typeof value !== "string") return null;
    out += `${key}\n${value}\n`;
  }
  return out;
}

async function verified(message: Record<string, unknown>, certs: SnsCertPort, topicArn: string): Promise<boolean> {
  const version = message.SignatureVersion;
  const algorithm = version === "1" ? "RSA-SHA1" : version === "2" ? "RSA-SHA256" : null;
  const certUrl = awsSnsUrl(message.SigningCertURL, true, topicArn);
  const toSign = snsStringToSign(message);
  if (!algorithm || !certUrl || !toSign || typeof message.Signature !== "string") return false;
  let cert: string;
  try {
    cert = await certs.get(certUrl.toString());
  } catch {
    return false;
  }
  try {
    return createVerify(algorithm).update(toSign, "utf8").verify(cert, message.Signature, "base64");
  } catch {
    return false;
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const when = (...candidates: unknown[]): Date | null => {
  for (const c of candidates) {
    const d = typeof c === "string" ? new Date(c) : null;
    if (d && !Number.isNaN(d.getTime())) return d;
  }
  return null;
};

/** SES's tags, `{ name: [value] }`, as `{ name: value }`. */
function sesTags(tags: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, values] of Object.entries(obj(tags))) {
    const first = Array.isArray(values) ? values[0] : values;
    if (typeof first === "string") out[name] = first;
  }
  return out;
}

const emails = (list: unknown, field: "emailAddress" | null): string[] =>
  Array.isArray(list) ? list.map((x) => (field ? obj(x)[field] : x)).filter((x): x is string => typeof x === "string") : [];

/** Null for an event this file does not hear, or a complaint marked `not-spam`. */
export function parseSesEvent(event: unknown, deliveryId: string, now: Date): ProviderReport | null {
  const e = obj(event);
  const kind = str(e.eventType) ?? str(e.notificationType);
  const mail = obj(e.mail);
  const base = { provider: "ses" as const, deliveryId, messageId: str(mail.messageId), tags: sesTags(mail.tags), to: emails(mail.destination, null) };
  const at = (part: Record<string, unknown>) => when(part.timestamp, mail.timestamp) ?? now;
  switch (kind) {
    case "Send":
      return { ...base, type: "sent", at: at(obj(e.send)) };
    case "Delivery": {
      const d = obj(e.delivery);
      const to = emails(d.recipients, null);
      return { ...base, type: "delivered", to: to.length ? to : base.to, at: at(d) };
    }
    case "Bounce": {
      const b = obj(e.bounce);
      const recipients = Array.isArray(b.bouncedRecipients) ? b.bouncedRecipients.map(obj) : [];
      const type = str(b.bounceType);
      const bounce = type === "Permanent" ? "hard" : type === "Transient" ? "soft" : null;
      const first = recipients[0] ?? {};
      const detail = reportDetail(first.diagnosticCode) ?? reportDetail(b.bounceSubType);
      const code = str(first.status) ?? str(b.bounceSubType);
      return { ...base, type: "bounced", bounce, detail: detail?.slice(0, MAX_DETAIL) ?? null, code: str(b.bounceSubType) ?? code, to: emails(b.bouncedRecipients, "emailAddress"), at: at(b) };
    }
    case "Complaint": {
      const c = obj(e.complaint);
      // A reader who said a message was not spam is not a complaint.
      if (str(c.complaintFeedbackType) === "not-spam") return null;
      return { ...base, type: "complained", to: emails(c.complainedRecipients, "emailAddress"), at: at(c) };
    }
    case "Reject": {
      const r = obj(e.reject);
      return { ...base, type: "rejected", detail: reportDetail(r.reason), at: now };
    }
    case "DeliveryDelay": {
      const d = obj(e.deliveryDelay);
      const to = emails(d.delayedRecipients, "emailAddress");
      return { ...base, type: "delivery_delayed", to: to.length ? to : base.to, at: at(d) };
    }
    case "Open":
      return { ...base, type: "opened", at: at(obj(e.open)) };
    case "Click": {
      const c = obj(e.click);
      return { ...base, type: "clicked", link: str(c.link), at: at(c) };
    }
    default:
      return null;
  }
}

/** Verify, read and hand on one SNS post. */
export async function handleSnsReport(input: SnsReportInput): Promise<ReportAnswer> {
  const topic = input.topicArn?.trim();
  if (!topic) return { status: 503, body: { error: "mail reports are not set up" } };
  let message: Record<string, unknown>;
  try {
    message = obj(JSON.parse(input.rawBody));
  } catch {
    return { status: 401, body: { error: "invalid signature" } };
  }
  // Only the topic a person named is read, and it is compared first: a post about another topic fetches nothing.
  if (message.TopicArn !== topic) return { status: 202, body: { ignored: true } };
  if (!(await verified(message, input.certs, topic))) return { status: 401, body: { error: "invalid signature" } };
  if (message.Type === "SubscriptionConfirmation") {
    const url = awsSnsUrl(message.SubscribeURL, false, topic);
    if (!url) return { status: 401, body: { error: "invalid signature" } };
    try {
      await input.confirm.confirm(url.toString());
      await input.onConfirmed?.();
    } catch {
      return { status: 500, body: { error: "could not confirm the subscription" } };
    }
    return { status: 200, body: { ok: true } };
  }
  if (message.Type !== "Notification") return { status: 202, body: { ignored: true } };
  let event: unknown;
  try {
    event = JSON.parse(String(message.Message));
  } catch {
    return { status: 202, body: { ignored: true } };
  }
  const report = parseSesEvent(event, String(message.MessageId), new Date(input.nowMs ?? Date.now()));
  return handOn(report ? [report] : [], input.onReport);
}

/** A certificate port that keeps each certificate a day. */
export function cachedCertPort(port: SnsCertPort, ttlMs = 24 * 60 * 60 * 1000, nowMs: () => number = Date.now): SnsCertPort {
  const kept = new Map<string, { pem: string; until: number }>();
  return {
    async get(url) {
      const hit = kept.get(url);
      if (hit && hit.until > nowMs()) return hit.pem;
      const pem = await port.get(url);
      kept.set(url, { pem, until: nowMs() + ttlMs });
      return pem;
    },
  };
}
