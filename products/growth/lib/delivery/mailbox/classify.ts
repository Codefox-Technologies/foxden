import PostalMime from "postal-mime";
import { reportDetail } from "@codefox/shared/email/provider-reports.ts";

/**
 * It decides nothing about an address.
 * - A DSN (RFC 3464): 5.x.x is hard, except 5.2.2 (a full mailbox), which is soft, as is 4.x.x; `Action: delayed` is
 * never a bounce.
 * - An ARF report (RFC 5965): `abuse` or `fraud` is a complaint; any other type is not a report.
 * - A bounce that is not a proper DSN is soft at most: nothing proves which address it was about.
 * The references the returned headers quote are for `./match.ts` to verify; the classifier never trusts one.
 */
export type MailboxReportKind = "hard" | "soft" | "delayed" | "complaint";

export interface MailboxItem {
  kind: MailboxReportKind;
  recipient: string | null;
  status: string | null;
  detail: string | null;
  /** As written, not yet verified. */
  refs: string[];
  plain: boolean;
}

export type Classified = { report: true; items: MailboxItem[] } | { report: false; why: "auto_reply" | "not_a_report" };

export function fieldsOf(block: string): Map<string, string> {
  const out = new Map<string, string>();
  const unfolded = block.replace(/\r\n/g, "\n").replace(/\n[ \t]+/g, " ");
  for (const line of unfolded.split("\n")) {
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const name = line.slice(0, at).trim().toLowerCase();
    if (!out.has(name)) out.set(name, line.slice(at + 1).trim());
  }
  return out;
}

function groupsOf(body: string): Array<Map<string, string>> {
  return body
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((g) => fieldsOf(g))
    .filter((g) => g.size > 0);
}

function addressOf(value: string | undefined): string | null {
  if (!value) return null;
  const v = value.includes(";") ? value.slice(value.indexOf(";") + 1) : value;
  const m = /<?([^<>\s;,]+@[^<>\s;,]+)>?/.exec(v);
  return m ? m[1]!.trim() : null;
}

const STATUS = /^([245])\.(\d{1,3})\.(\d{1,3})/;

function kindOf(action: string | undefined, status: string | null): MailboxReportKind | null {
  const a = (action ?? "").toLowerCase().trim();
  if (a === "delayed") return "delayed";
  if (a !== "failed") return null;
  if (!status) return "soft";
  if (status.startsWith("4.")) return "soft";
  if (status === "5.2.2") return "soft";
  return status.startsWith("5.") ? "hard" : null;
}

function refsIn(text: string): string[] {
  const refs: string[] = [];
  const unfolded = text.replace(/\r\n/g, "\n").replace(/\n[ \t]+/g, " ");
  for (const m of unfolded.matchAll(/^(x-foxden-ref|message-id|x-original-message-id)\s*:\s*(\S+)/gim)) refs.push(m[2]!);
  return refs;
}

const BOUNCE_FROM = /^(mailer-daemon|postmaster|mail-daemon|mailerdaemon)@/i;
const BOUNCE_SUBJECT = /(undeliverable|undelivered|delivery status notification|delivery (has )?failed|delivery failure|returned mail|failure notice|mail delivery (failed|system)|could not be delivered)/i;
const BOUNCE_WORDS = /(couldn'?t be found|could not be found|does ?n[o']t exist|user unknown|unknown user|no such user|recipient not found|recipient address rejected|mailbox (is )?unavailable|mailbox not found|address rejected|invalid recipient|unknown recipient|mailbox (is )?full|quota exceeded)/i;
const AUTO_SUBJECT = /^\s*(out of (the )?office|automatic reply|auto(matic)?[- ]?(reply|response)|abwesenheit|absence)/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

type Parsed = Awaited<ReturnType<typeof PostalMime.parse>>;

const header = (email: Parsed, name: string) => email.headers.find((h) => h.key === name)?.value ?? "";
const textOf = (content: unknown): string => (typeof content === "string" ? content : content instanceof ArrayBuffer ? new TextDecoder().decode(content) : ArrayBuffer.isView(content) ? new TextDecoder().decode(content as Uint8Array) : "");

export async function classifyMailboxMessage(source: Uint8Array | string): Promise<Classified> {
  const email = await PostalMime.parse(source, { attachmentEncoding: "utf8", forceRfc822Attachments: true });
  const type = header(email, "content-type").toLowerCase();
  const parts = email.attachments.map((a) => ({ type: (a.mimeType ?? "").toLowerCase(), text: textOf(a.content) }));
  const returned = parts.filter((p) => p.type === "text/rfc822-headers" || p.type === "message/rfc822" || p.type === "message/rfc822-headers" || p.type === "message/global-headers").map((p) => p.text).join("\n");

  if (type.startsWith("multipart/report") && /report-type\s*=\s*"?delivery-status/.test(type)) {
    const dsn = parts.find((p) => p.type === "message/delivery-status" || p.type === "message/global-delivery-status");
    if (!dsn) return { report: false, why: "not_a_report" };
    const [first, ...rest] = groupsOf(dsn.text);
    const perMessage = first && !first.has("final-recipient") ? first : null;
    const recipients = perMessage ? rest : [first!, ...rest].filter(Boolean);
    const refs = [...refsIn(returned), ...(perMessage?.get("x-original-message-id") ? [perMessage.get("x-original-message-id")!] : [])];
    const items: MailboxItem[] = [];
    for (const r of recipients) {
      const status = STATUS.exec(r.get("status") ?? "")?.[0] ?? null;
      const kind = kindOf(r.get("action"), status);
      if (!kind) continue;
      const diag = (r.get("diagnostic-code") ?? "").replace(/^[a-z0-9-]+;\s*/i, "");
      items.push({ kind, recipient: addressOf(r.get("final-recipient")) ?? addressOf(r.get("original-recipient")), status, detail: reportDetail(diag), refs, plain: false });
    }
    return items.length ? { report: true, items } : { report: false, why: "not_a_report" };
  }

  if (type.startsWith("multipart/report") && /report-type\s*=\s*"?feedback-report/.test(type)) {
    const arf = parts.find((p) => p.type === "message/feedback-report");
    if (!arf) return { report: false, why: "not_a_report" };
    const f = fieldsOf(arf.text);
    const feedback = (f.get("feedback-type") ?? "").toLowerCase();
    if (feedback !== "abuse" && feedback !== "fraud") return { report: false, why: "not_a_report" };
    const original = fieldsOf(returned.split(/\r?\n\r?\n/)[0] ?? "");
    const recipient = addressOf(f.get("original-rcpt-to")) ?? addressOf(original.get("to"));
    return { report: true, items: [{ kind: "complaint", recipient, status: null, detail: reportDetail(`Feedback-Type: ${feedback}`), refs: refsIn(returned), plain: false }] };
  }

  // A server that writes no DSN: soft at most, whatever it says.
  const from = email.from?.address ?? "";
  const subject = email.subject ?? "";
  const text = email.text ?? "";
  const bounceLike = BOUNCE_FROM.test(from) || BOUNCE_SUBJECT.test(subject) || header(email, "x-ms-exchange-message-is-ndr") !== "" || email.headers.some((h) => h.key === "x-ms-exchange-message-is-ndr");
  const words = BOUNCE_WORDS.exec(text);
  if (bounceLike && words) {
    const quotedTo = /^to:\s*(.+)$/im.exec(text.split(/original message headers:/i)[1] ?? "")?.[1];
    const own = new Set([from.toLowerCase(), ...(email.to ?? []).map((t) => (t.address ?? "").toLowerCase())]);
    const recipient = addressOf(quotedTo) ?? [...text.matchAll(EMAIL)].map((m) => m[0]).find((a) => !own.has(a.toLowerCase()) && !/^(mailer-daemon|postmaster)@/i.test(a)) ?? null;
    const line = text.split(/\r?\n/).find((l) => BOUNCE_WORDS.test(l)) ?? words[0];
    return { report: true, items: [{ kind: "soft", recipient, status: STATUS.exec(/\b([45]\.\d{1,3}\.\d{1,3})\b/.exec(text)?.[1] ?? "")?.[0] ?? null, detail: reportDetail(line), refs: refsIn(text), plain: true }] };
  }

  const auto = header(email, "auto-submitted").toLowerCase();
  if ((auto && auto !== "no") || email.headers.some((h) => h.key === "x-autoreply" || h.key === "x-autorespond") || AUTO_SUBJECT.test(subject)) return { report: false, why: "auto_reply" };
  return { report: false, why: "not_a_report" };
}
