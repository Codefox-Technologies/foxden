import { createSign, randomUUID, sign } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { snsStringToSign } from "@codefox/shared/email/reports-sns.ts";
import type { Db } from "@/lib/db/client";
import { openReportsPassword } from "../box";
import { practiceDir, practiceSent, readPracticeScript } from "../drivers/practice";
import { dropInPracticeMailbox, practiceMailboxAllowed, practiceReturnEml } from "../mailbox/practice";
import { getServiceRow } from "../router";
import { postmarkTags } from "../tagging";
import { PRACTICE_CERT_URL, practiceSendgridSigner, practiceSnsSigner } from "./practice-keys";
import { handleServiceReport, reportSourceOf } from "./route";

/**
 * Signed the way the provider signs and posted to the real report handler, so the whole path runs. Only where
 * practice is allowed.
 */

interface Sent {
  to: string;
  messageId: string;
  tags: Array<{ name: string; value: string }>;
  at: string;
  from: string;
  subject: string;
  headers?: Record<string, string>;
  envelopeFrom?: string | null;
}

export type Outcome = "delivered" | "hard" | "soft" | "complaint";

const reportedFile = (id: string) => path.join(practiceDir()!, `${id}.reported.json`);

function reportedOf(id: string): Set<string> {
  const file = reportedFile(id);
  return new Set(existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as string[]) : []);
}

/** What the service's script says for an address, or null when it says nothing of it. */
export function scriptedOutcome(id: string, to: string): Outcome | null {
  const s = readPracticeScript(id);
  const has = (list?: string[]) => (list ?? []).map((a) => a.toLowerCase()).includes(to.toLowerCase());
  return has(s.bounce) ? "hard" : has(s.complain) ? "complaint" : has(s.soft) ? "soft" : null;
}

export interface PracticeReportOptions {
  outcome?: (to: string) => Outcome | null;
}

export function snsEnvelope(topicArn: string, event: unknown): string {
  const message: Record<string, unknown> = { Type: "Notification", MessageId: randomUUID(), TopicArn: topicArn, Message: JSON.stringify(event), Timestamp: new Date().toISOString() };
  const signature = createSign("RSA-SHA256").update(snsStringToSign(message)!).sign(practiceSnsSigner(), "base64");
  return JSON.stringify({ ...message, SignatureVersion: "2", Signature: signature, SigningCertURL: PRACTICE_CERT_URL });
}

function sesEvents(m: Sent, outcome: Outcome): unknown[] {
  const mail = { timestamp: m.at, messageId: m.messageId, destination: [m.to], tags: Object.fromEntries(m.tags.map((t) => [t.name, [t.value]])) };
  const at = new Date().toISOString();
  const send = { eventType: "Send", mail, send: {} };
  if (outcome === "hard") return [send, { eventType: "Bounce", mail, bounce: { bounceType: "Permanent", bounceSubType: "General", bouncedRecipients: [{ emailAddress: m.to, status: "5.1.1", diagnosticCode: "smtp; 550 5.1.1 user unknown" }], timestamp: at } }];
  if (outcome === "soft") return [send, { eventType: "Bounce", mail, bounce: { bounceType: "Transient", bounceSubType: "MailboxFull", bouncedRecipients: [{ emailAddress: m.to, status: "5.2.2", diagnosticCode: "smtp; 552 5.2.2 mailbox full" }], timestamp: at } }];
  if (outcome === "complaint") return [send, { eventType: "Delivery", mail, delivery: { timestamp: at, recipients: [m.to] } }, { eventType: "Complaint", mail, complaint: { complainedRecipients: [{ emailAddress: m.to }], timestamp: at, complaintFeedbackType: "abuse" } }];
  return [send, { eventType: "Delivery", mail, delivery: { timestamp: at, recipients: [m.to] } }];
}

function postmarkRecords(m: Sent, outcome: Outcome): unknown[] {
  const meta = postmarkTags(m.tags);
  const base = { MessageID: m.messageId, Metadata: meta, Tag: meta.email_type ?? "", MessageStream: "broadcast" };
  const at = new Date().toISOString();
  if (outcome === "hard") return [{ ...base, RecordType: "Bounce", Type: "HardBounce", TypeCode: 1, Email: m.to, BouncedAt: at, Details: "smtp;550 5.1.1 user unknown", Inactive: true }];
  if (outcome === "soft") return [{ ...base, RecordType: "Bounce", Type: "SoftBounce", TypeCode: 4096, Email: m.to, BouncedAt: at, Details: "smtp;452 4.2.2 mailbox full", Inactive: false }];
  if (outcome === "complaint") return [{ ...base, RecordType: "Delivery", Recipient: m.to, DeliveredAt: at }, { ...base, RecordType: "SpamComplaint", Type: "SpamComplaint", TypeCode: 512, Email: m.to, BouncedAt: at, Inactive: true }];
  return [{ ...base, RecordType: "Delivery", Recipient: m.to, DeliveredAt: at }];
}

function sendgridEvents(m: Sent, outcome: Outcome): unknown[] {
  const args = Object.fromEntries(m.tags.map((t) => [t.name, t.value]));
  const ts = Math.floor(Date.now() / 1000);
  // Growth's own Message-ID is already in angle brackets.
  const bare = m.messageId.replace(/^<|>$/g, "");
  const base = { email: m.to, timestamp: ts, "smtp-id": `<${bare}>`, sg_message_id: bare, ...args };
  const id = () => randomUUID();
  const processed = { ...base, event: "processed", sg_event_id: id() };
  if (outcome === "hard") return [processed, { ...base, event: "bounce", type: "bounce", status: "5.1.1", reason: "550 5.1.1 user unknown", sg_event_id: id() }];
  if (outcome === "soft") return [processed, { ...base, event: "deferred", response: "452 mailbox full", sg_event_id: id() }];
  if (outcome === "complaint") return [processed, { ...base, event: "delivered", sg_event_id: id() }, { ...base, event: "spamreport", sg_event_id: id() }];
  return [processed, { ...base, event: "delivered", sg_event_id: id() }];
}

export async function practiceReportPosts(db: Db, serviceId: string, opts: PracticeReportOptions = {}): Promise<Array<{ body: string; headers: Record<string, string> }>> {
  const row = await getServiceRow(db, serviceId);
  if (!row?.practice || !practiceDir()) return [];
  const outcomeOf = (id: string, to: string): Outcome => scriptedOutcome(id, to) ?? opts.outcome?.(to) ?? "delivered";
  const source = reportSourceOf(row);
  const done = reportedOf(serviceId);
  const fresh = (practiceSent(serviceId) as unknown as Sent[]).filter((m) => !done.has(m.messageId));
  const posts: Array<{ body: string; headers: Record<string, string> }> = [];
  if (source === "ses" && row.reportsSettings.topic_arn) {
    for (const m of fresh) for (const e of sesEvents(m, outcomeOf(serviceId, m.to))) posts.push({ body: snsEnvelope(row.reportsSettings.topic_arn, e), headers: { "content-type": "text/plain; charset=UTF-8", "x-amz-sns-message-type": "Notification" } });
  } else if (source === "postmark" && row.reportsSettings.user && row.reportsBox) {
    const password = openReportsPassword(row.id, row.reportsBox) ?? "";
    const auth = `Basic ${Buffer.from(`${row.reportsSettings.user}:${password}`).toString("base64")}`;
    for (const m of fresh) for (const r of postmarkRecords(m, outcomeOf(serviceId, m.to))) posts.push({ body: JSON.stringify(r), headers: { authorization: auth, "x-pm-webhook-trace-id": randomUUID(), "content-type": "application/json" } });
  } else if (source === "sendgrid" && fresh.length) {
    const body = JSON.stringify(fresh.flatMap((m) => sendgridEvents(m, outcomeOf(serviceId, m.to))));
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = sign("sha256", Buffer.from(ts + body), { key: practiceSendgridSigner(), dsaEncoding: "der" }).toString("base64");
    posts.push({ body, headers: { "x-twilio-email-event-webhook-signature": signature, "x-twilio-email-event-webhook-timestamp": ts, "content-type": "application/json" } });
  } else if (row.reports === "mailbox" && row.kind === "smtp" && practiceMailboxAllowed()) {
    // A mail server with no reports of its own: bounces come back to the envelope sender, the bounce mailbox; a message
    // delivered says nothing.
    for (const m of fresh) {
      const kind = outcomeOf(serviceId, m.to);
      if (kind === "delivered" || !m.envelopeFrom) continue;
      dropInPracticeMailbox(practiceReturnEml({ kind, to: m.to, bounceAddress: m.envelopeFrom, from: m.from, subject: m.subject, headers: m.headers ?? {}, messageId: m.messageId.startsWith("<") ? m.messageId : null, at: new Date() }));
    }
  } else return [];
  writeFileSync(reportedFile(serviceId), JSON.stringify([...done, ...fresh.map((m) => m.messageId)]));
  return posts;
}

export async function deliverPracticeReports(db: Db, serviceId: string, opts: PracticeReportOptions = {}): Promise<{ posted: number; taken: number; statuses: number[] }> {
  const posts = await practiceReportPosts(db, serviceId, opts);
  const statuses: number[] = [];
  for (const p of posts) {
    const answer = await handleServiceReport(db, serviceId, p.body, { get: (name) => p.headers[name.toLowerCase()] ?? null });
    statuses.push(answer?.status ?? 404);
  }
  return { posted: posts.length, taken: statuses.filter((s) => s === 200).length, statuses };
}
