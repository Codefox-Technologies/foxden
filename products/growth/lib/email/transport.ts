import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import nodemailer from "nodemailer";
import {
  createMailTransport,
  MAIL_OFF_COPY,
  type MailMessage as SharedMailMessage,
  type SendResult,
} from "@codefox/shared/email/transport.ts";
import { sendResendEmail } from "@codefox/shared/email/resend.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";

/**
 * The suite's own mail service, configured from Growth's environment. `sendMail` and `mailConfigured` ask the router
 * (`lib/delivery/router.ts`), which sends through the service in use; this transport is one row of its.
 * Each message names its own From (a sender a person chose), its tags, which Resend echoes back so Growth can tell
 * its own reports from another app's on a shared account, and its retry key, so a retry within a day is not sent
 * twice. A test mailbox (`EMAIL_FILE_DIR`) counts as sent. nodemailer stays in the product so the shared package
 * needs no peer dependency.
 */

export interface GrowthMail extends SharedMailMessage {
  from: string;
  /** Resend's correlation tags (`lib/mail/tags.ts`). */
  tags: { name: string; value: string }[];
  /** A test through one mail service on purpose (`lib/delivery`), even one not in use; else the router picks. */
  serviceId?: string;
}

export type { SendResult };

export const MAIL_OFF = MAIL_OFF_COPY;

let fileDirMade: string | undefined;

const transport = createMailTransport<GrowthMail>({
  config: () => env(),
  fromAddress: (msg) => msg.from,
  tagsFor: (msg) => msg.tags,
  smtpFactory: (smtpUrl) => nodemailer.createTransport(smtpUrl),
  // The suite's Resend driver, with a refusal left as the `ResendError` it is (status and Resend's own words) rather
  // than folded into a message: a campaign tells a refused account (it pauses) from a refused address (that one fails)
  // from no answer at all (tried again with the same retry key) by them (lib/campaigns/classify.ts).
  resendFactory: (apiKey) => ({
    emails: {
      send: async (payload, options) => {
        const { byPerson, ...email } = payload;
        const { id } = await sendResendEmail(email, { apiKey, byPerson, idempotencyKey: options?.idempotencyKey });
        return { data: { id }, error: null };
      },
    },
  }),
  captured: () => Boolean(env().EMAIL_FILE_DIR),
  onSuppressed: (msg) => {
    // The test mailbox: what would have gone out, a JSON line each, without the HTML, with its headers and retry key.
    const dir = env().EMAIL_FILE_DIR;
    if (!dir) return;
    if (fileDirMade !== dir) {
      mkdirSync(dir, { recursive: true });
      fileDirMade = dir;
    }
    appendFileSync(
      join(dir, "mailbox.jsonl"),
      JSON.stringify({ at: new Date().toISOString(), from: msg.from, to: msg.to, subject: msg.subject, text: msg.text, emailType: msg.emailType, tags: msg.tags, headers: msg.headers ?? {}, retryKey: msg.idempotencyKey ?? null }) + "\n",
    );
  },
});

export const sentMailbox = transport.sentMailbox;
export const clearSentMailbox = transport.clearSentMailbox;
export const setSmtpFactoryForTests = transport.setSmtpFactoryForTests;
export const setResendFactoryForTests = transport.setResendFactoryForTests;

export function suiteConfigured(): boolean {
  return transport.configured();
}

/**
 * Whether a message handed to Growth's mail reaches anyone. Inside a transaction, pass it: asked of the pool, the
 * transaction would hold one connection while it waits for a second.
 */
export async function mailConfigured(dbx?: DbOrTx): Promise<boolean> {
  return (await import("@/lib/delivery/router")).mailConfigured(dbx);
}

export function mailCaptured(): boolean {
  const e = env();
  return e.EMAIL_BACKEND === "none" && Boolean(e.EMAIL_FILE_DIR);
}

/** Never a key, a password or a secret. */
export interface MailService {
  on: boolean;
  provider: "resend" | "smtp" | "captured" | "none";
  /** Resend, with the reports' signing secret set. */
  reports: boolean;
}

export function mailService(): MailService {
  const e = env();
  const on = suiteConfigured();
  const provider = !on ? "none" : mailCaptured() ? "captured" : e.EMAIL_BACKEND === "resend" ? "resend" : e.EMAIL_BACKEND === "smtp" ? "smtp" : "none";
  return { on, provider, reports: provider === "resend" && Boolean(e.RESEND_WEBHOOK_SECRET) };
}

/**
 * Which mail service and which account of it: its kind and a short digest of the Resend key or the SMTP server's
 * address, never the key. A message left in doubt is retried only under the same one (lib/campaigns/send.ts).
 */
export function mailIdentity(): string {
  const e = env();
  const { provider } = mailService();
  const digest = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
  if (provider === "resend") return `resend:${digest(e.RESEND_API_KEY ?? "")}`;
  if (provider === "smtp") {
    let host = e.SMTP_URL ?? "";
    try {
      const u = new URL(host);
      host = `${u.hostname}:${u.port}:${u.username}`;
    } catch {
      // Not a URL: the whole string stands for the server.
    }
    return `smtp:${digest(host)}`;
  }
  return provider;
}

export function suiteSend(msg: GrowthMail): Promise<SendResult> {
  return transport.sendMail(msg);
}

/** Throws when the provider refuses it, so a job retries. */
export async function sendMail(msg: GrowthMail): Promise<SendResult & { identity?: string; serviceId?: string }> {
  return (await import("@/lib/delivery/router")).routeMail(msg);
}
