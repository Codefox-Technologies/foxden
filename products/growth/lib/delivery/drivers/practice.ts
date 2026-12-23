import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finishMail } from "@codefox/shared/email/envelope.ts";
import { ProviderSendError } from "@codefox/shared/email/provider-error.ts";
import { env } from "@/lib/config/env";
import type { MailServiceKind } from "@/lib/db/schema";
import type { SesIdentityRead } from "@/lib/mail/dns";
import { smtpTagging } from "../tagging";
import type { CheckFound, Driver, DriverService } from "./types";

/**
 * Allowed only while `EMAIL_FILE_DIR` is set (never a deploy key). On a real server it refuses to send, so it can
 * never say it sent what it did not. A script beside it, `<id>.script.json`, makes it misbehave as its kind does,
 * each refusal in its provider's own shape.
 */

export interface PracticeScript {
  refuse?: { cause: "key" | "capacity" | "setup" | "reputation" | "address"; words?: string } | null;
  refuseAfter?: number;
  unreachable?: boolean;
  unreachableUntil?: string;
  noAnswer?: number;
  check?: { sandbox?: boolean; health?: string; streamType?: string; unsubscribe?: string; maxRate?: number; refuse?: { cause: "key" | "setup" | "outage" | "reputation" | "capacity"; words: string } | null; sent24h?: number; quota24h?: number };
  bounce?: string[];
  soft?: string[];
  complain?: string[];
  identity?: Record<string, Partial<SesIdentityRead> | null>;
}

/** The practice folder, or null on a server with no test mailbox. */
export const practiceDir = (): string | null => {
  const dir = env().EMAIL_FILE_DIR;
  return dir ? path.join(dir, "services") : null;
};

export const practiceAllowed = (): boolean => practiceDir() !== null;

/** It refuses rather than pretend. */
export const PRACTICE_REFUSAL = "This is a practice service, and this server has no test mailbox: it sends nothing.";

const scriptPath = (dir: string, id: string) => path.join(dir, `${id}.script.json`);

export function readPracticeScript(id: string): PracticeScript {
  const dir = practiceDir();
  if (!dir || !existsSync(scriptPath(dir, id))) return {};
  try {
    return JSON.parse(readFileSync(scriptPath(dir, id), "utf8")) as PracticeScript;
  } catch {
    return {};
  }
}

export function writePracticeScript(id: string, script: PracticeScript): void {
  const dir = practiceDir();
  if (!dir) throw new Error(PRACTICE_REFUSAL);
  mkdirSync(dir, { recursive: true });
  writeFileSync(scriptPath(dir, id), JSON.stringify(script, null, 2));
}

export function practiceSent(id: string): Array<Record<string, unknown>> {
  const dir = practiceDir();
  const file = dir ? path.join(dir, `${id}.jsonl`) : null;
  if (!file || !existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function refusal(kind: MailServiceKind, cause: NonNullable<PracticeScript["refuse"]>["cause"], words?: string): Error {
  const ses = (status: number, code: string, said: string) => new ProviderSendError({ provider: "ses", status, code, providerMessage: words ?? said, reached: true });
  const postmark = (status: number, code: number, said: string) => new ProviderSendError({ provider: "postmark", status, code: String(code), providerMessage: words ?? said, reached: true });
  const smtp = (props: Record<string, unknown>, said: string) => Object.assign(new Error(words ?? said), props);
  if (kind === "ses") {
    if (cause === "key") return ses(403, "UnrecognizedClientException", "The security token included in the request is invalid.");
    if (cause === "capacity") return ses(400, "ThrottlingException", "Daily message quota exceeded.");
    if (cause === "setup") return ses(400, "MailFromDomainNotVerifiedException", "The message can't be sent because the sending domain isn't verified.");
    if (cause === "reputation") return ses(400, "SendingPausedException", "Sending paused for this account.");
    return ses(400, "MessageRejected", "Email address is not verified.");
  }
  if (kind === "postmark") {
    if (cause === "key") return postmark(401, 10, "The Server Token you provided in the X-Postmark-Server-Token request header was invalid.");
    if (cause === "capacity") return postmark(422, 405, "You have run out of credits.");
    if (cause === "setup") return postmark(422, 1235, "The 'MessageStream' provided does not exist on this server.");
    if (cause === "reputation") return postmark(422, 1000, "This server is suspended.");
    return postmark(422, 406, "You tried to send to recipient(s) that have been marked as inactive.");
  }
  // A mail server cannot say why it refuses an account beyond its sign-in: anything else at MAIL FROM is the cautious
  // reading, as a real one's would be.
  if (cause === "key") return smtp({ code: "EAUTH", command: "AUTH PLAIN", responseCode: 535 }, "Invalid login: 535 5.7.8 Authentication credentials invalid");
  if (cause === "address") return smtp({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550 }, "550 5.1.1 Recipient address rejected: User unknown");
  return smtp({ code: "EENVELOPE", command: "MAIL FROM", responseCode: 554 }, "554 5.7.1 Sender refused");
}

function unreachable(kind: MailServiceKind): Error {
  if (kind === "smtp") return Object.assign(new Error("connect ECONNREFUSED"), { code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN" });
  return new ProviderSendError({ provider: kind === "postmark" ? "postmark" : "ses", status: undefined, code: "ECONNREFUSED", providerMessage: "fetch failed (ECONNREFUSED)", reached: false });
}

function noAnswer(kind: MailServiceKind): Error {
  if (kind === "smtp") return Object.assign(new Error("Timeout"), { code: "ETIMEDOUT", command: "DATA" });
  return new ProviderSendError({ provider: kind === "postmark" ? "postmark" : "ses", status: undefined, code: null, providerMessage: "The request timed out.", reached: true });
}

function isUnreachable(script: PracticeScript, now: Date): boolean {
  if (script.unreachable) return true;
  return Boolean(script.unreachableUntil && new Date(script.unreachableUntil).getTime() > now.getTime());
}

export const practiceDriver: Driver = {
  async send(service: DriverService, _secrets, msg) {
    const dir = practiceDir();
    if (!dir) throw new Error(PRACTICE_REFUSAL);
    const script = readPracticeScript(service.id);
    const now = new Date();
    if (isUnreachable(script, now)) throw unreachable(service.kind);
    if (script.noAnswer && script.noAnswer > 0) {
      writePracticeScript(service.id, { ...script, noAnswer: script.noAnswer - 1 });
      throw noAnswer(service.kind);
    }
    if (script.refuse && practiceSent(service.id).length >= (script.refuseAfter ?? 0)) throw refusal(service.kind, script.refuse.cause, script.refuse.words);
    // As a real one does.
    const tagging = service.kind === "smtp" ? smtpTagging({ tags: msg.tags, from: msg.from, reports: service.reports, reportsSettings: service.reportsSettings }) : null;
    const finished = finishMail(tagging ? { ...msg, headers: { ...(msg.headers ?? {}), ...tagging.headers } } : msg, { byPerson: msg.byPerson });
    const messageId = tagging?.messageId ?? `practice-${randomUUID()}`;
    const envelopeFrom = service.kind === "smtp" && service.reports === "mailbox" && service.reportsSettings.mailbox_address ? service.reportsSettings.mailbox_address : null;
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      path.join(dir, `${service.id}.jsonl`),
      `${JSON.stringify({ at: now.toISOString(), service: service.id, kind: service.kind, messageId, from: msg.from, envelopeFrom, to: msg.to, subject: finished.subject, text: finished.text, emailType: msg.emailType, tags: msg.tags, headers: finished.headers })}\n`,
    );
    return { outcome: "suppressed", messageId };
  },

  async check(service): Promise<CheckFound> {
    if (!practiceAllowed()) return { ok: false, cause: "setup", words: PRACTICE_REFUSAL, maxRate: null, facts: {} };
    const script = readPracticeScript(service.id);
    const c = script.check ?? {};
    if (isUnreachable(script, new Date())) return { ok: false, cause: "outage", words: "The practice service could not be reached.", maxRate: null, facts: {} };
    if (c.refuse) return { ok: false, cause: c.refuse.cause, words: c.refuse.words, maxRate: null, facts: {} };
    if (service.kind === "ses") {
      const facts = { sandbox: c.sandbox ?? false, sending_enabled: true, health: c.health ?? "HEALTHY", max_send_rate: c.maxRate ?? 14, quota_24h: c.quota24h ?? 50000, sent_24h: c.sent24h ?? 0, configuration_set: service.settings.configuration_set ?? null };
      if (facts.health === "SHUTDOWN") return { ok: false, cause: "reputation", words: "Amazon shut this account down for sending.", maxRate: facts.max_send_rate, facts };
      return { ok: true, words: facts.sandbox ? "The practice account answered. It is in the sandbox." : "The practice account answered. Sending is on.", maxRate: facts.max_send_rate, facts };
    }
    if (service.kind === "postmark") {
      const facts = { server: "Practice server", delivery_type: "Live", stream_type: c.streamType ?? "Broadcasts", unsubscribe: c.unsubscribe ?? "Custom" };
      return { ok: true, words: `The practice server answered: the ${facts.stream_type} stream ${service.settings.stream ?? ""}.`, maxRate: null, facts };
    }
    return { ok: true, words: `${service.settings.host ?? "The practice server"} answered and took the sign-in.`, maxRate: null, facts: { host: service.settings.host ?? null, signed_in: true } };
  },
};
