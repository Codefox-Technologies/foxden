/**
 * Postmark does not sign a webhook; it offers basic authentication, so the product makes a user and password and
 * this compares them in constant time. No credentials set: 503, so Postmark keeps the event. None sent, or wrong
 * ones: 401, nothing read.
 * The delivery id is `X-PM-Webhook-Trace-Id` (the same on every retry) with the record's kind and message id; the
 * record's numeric id is past JavaScript's exact integers.
 * HardBounce, BadEmailAddress or anything marked `Inactive` is hard; SoftBounce, Transient and DnsError soft;
 * Blocked and DMARCPolicy are about the sender, never against the address. A SubscriptionChange for
 * ManualSuppression is an unsubscribe, for HardBounce or SpamComplaint that report again; one that lifts a
 * suppression is no report.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { handOn, reportDetail, type BounceKind, type ProviderReport, type ReportAnswer, type ReportHeaders } from "./provider-reports.ts";

export interface PostmarkCredentials {
  user: string;
  password: string;
}

export interface PostmarkReportInput {
  rawBody: string;
  headers: ReportHeaders;
  /** The webhook's user and password; null: the reports are not set up. */
  credentials: PostmarkCredentials | null | undefined;
  onReport: (report: ProviderReport) => Promise<void>;
  nowMs?: number;
}

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** Whether the request's basic authentication is exactly these credentials, compared in constant time. */
export function basicAuthMatches(header: string | null, expected: PostmarkCredentials): boolean {
  const given = header?.match(/^Basic\s+([A-Za-z0-9+/=]+)\s*$/i)?.[1];
  let decoded = "";
  try {
    decoded = given ? Buffer.from(given, "base64").toString("utf8") : "";
  } catch {
    decoded = "";
  }
  // Both sides hashed first, so the comparison is constant time whatever the lengths.
  return timingSafeEqual(digest(decoded), digest(`${expected.user}:${expected.password}`)) && Boolean(given);
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);
const when = (...candidates: unknown[]): Date | null => {
  for (const c of candidates) {
    const d = typeof c === "string" ? new Date(c) : null;
    if (d && !Number.isNaN(d.getTime())) return d;
  }
  return null;
};

/** Postmark's metadata as the message's tags, with its Tag as the type when the metadata has none. */
function tagsOf(record: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(record.Metadata))) if (typeof v === "string") out[k] = v;
  if (!out.email_type && typeof record.Tag === "string" && record.Tag) out.email_type = record.Tag;
  return out;
}

const HARD = new Set(["HardBounce", "BadEmailAddress", "ManuallyDeactivated"]);
const SOFT = new Set(["SoftBounce", "Transient", "DnsError", "ChallengeVerification"]);
const SENDER = new Set(["Blocked", "DMARCPolicy", "SMTPApiError", "InboundError", "TemplateRenderingFailed"]);

function bounceKindOf(record: Record<string, unknown>): BounceKind | "complaint" | "ignore" {
  const type = str(record.Type) ?? "";
  if (type === "SpamComplaint") return "complaint";
  if (record.Inactive === true && !SENDER.has(type)) return "hard";
  if (HARD.has(type)) return "hard";
  if (type === "Unknown") return null;
  if (SOFT.has(type)) return "soft";
  if (SENDER.has(type)) return "blocked";
  // An auto-responder, an address change, an unsubscribe request by mail: not a bounce.
  return "ignore";
}

/** One webhook body, read: its report, or null for a record this file does not use. */
export function parsePostmarkReport(body: unknown, deliveryId: string, now: Date): ProviderReport | null {
  const r = obj(body);
  const base = { provider: "postmark" as const, deliveryId, messageId: str(r.MessageID), tags: tagsOf(r) };
  switch (r.RecordType) {
    case "Bounce": {
      const kind = bounceKindOf(r);
      if (kind === "ignore") return null;
      const to = [str(r.Email)].filter((x): x is string => Boolean(x));
      const at = when(r.BouncedAt) ?? now;
      if (kind === "complaint") return { ...base, type: "complained", to, at };
      return { ...base, type: "bounced", bounce: kind, detail: reportDetail(r.Details) ?? reportDetail(r.Description), code: str(r.TypeCode) ?? str(r.Type), to, at };
    }
    case "SpamComplaint":
      return { ...base, type: "complained", to: [str(r.Email)].filter((x): x is string => Boolean(x)), at: when(r.BouncedAt) ?? now };
    case "Delivery":
      return { ...base, type: "delivered", to: [str(r.Recipient)].filter((x): x is string => Boolean(x)), at: when(r.DeliveredAt) ?? now };
    case "SubscriptionChange": {
      if (r.SuppressSending !== true) return null;
      const to = [str(r.Recipient)].filter((x): x is string => Boolean(x));
      const at = when(r.ChangedAt) ?? now;
      switch (r.SuppressionReason) {
        case "ManualSuppression":
          return { ...base, type: "unsubscribed", detail: "The reader unsubscribed through Postmark's link.", to, at };
        case "HardBounce":
          return { ...base, type: "bounced", bounce: "hard", detail: "Postmark stopped sending to this address after a hard bounce.", code: "HardBounce", to, at };
        case "SpamComplaint":
          return { ...base, type: "complained", to, at };
        default:
          return null;
      }
    }
    case "Open":
      return { ...base, type: "opened", to: [str(r.Recipient)].filter((x): x is string => Boolean(x)), at: when(r.ReceivedAt) ?? now };
    case "Click":
      return { ...base, type: "clicked", link: str(r.OriginalLink), to: [str(r.Recipient)].filter((x): x is string => Boolean(x)), at: when(r.ReceivedAt) ?? now };
    default:
      return null;
  }
}

/** Check, read and hand on one Postmark webhook post. */
export async function handlePostmarkReport(input: PostmarkReportInput): Promise<ReportAnswer> {
  const credentials = input.credentials;
  if (!credentials?.user || !credentials.password) return { status: 503, body: { error: "mail reports are not set up" } };
  if (!basicAuthMatches(input.headers.get("authorization"), credentials)) return { status: 401, body: { error: "invalid credentials" } };
  let body: unknown;
  try {
    body = JSON.parse(input.rawBody);
  } catch {
    return { status: 202, body: { ignored: true } };
  }
  const record = obj(body);
  const trace = input.headers.get("x-pm-webhook-trace-id");
  // A record's numeric ID is past JavaScript's exact integers, so the message's own id stands for it.
  const id = str(record.MessageID) ?? "";
  const report = parsePostmarkReport(body, trace ? `${trace}:${String(record.RecordType)}:${id}` : `postmark:${String(record.RecordType)}:${id}`, new Date(input.nowMs ?? Date.now()));
  return handOn(report ? [report] : [], input.onReport);
}
