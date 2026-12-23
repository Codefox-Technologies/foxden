/**
 * `sendMail()` over the backend `EMAIL_BACKEND` names.
 * - `smtp`: `accepted` means the next hop returned 250. Never claim delivery.
 * - `resend`: `delivered_pending`; delivery and bounces arrive later by webhook, so record no audit event at send
 * time.
 * - `none`: `suppressed`; the message lands in `sentMailbox`.
 * nodemailer arrives as `smtpFactory`, so no mail library is needed in this package.
 * A message's `idempotencyKey` reaches Resend only: over SMTP a retry after a lost 250 may repeat.
 * `SendResult.messageId` is what a later report is matched by.
 */

import { defaultReplyTo, finishMail } from "./envelope.ts";
import { mailConfigured, mailOutcome, type MailOutcome } from "./outcome.ts";
import { resendFetchClient } from "./resend.ts";

export { MAIL_OFF_COPY, mailConfigured, mailOutcome, type MailOutcome } from "./outcome.ts";

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** A sender-generated SMTP Message-ID to correlate inbound replies. */
  messageId?: string;
  /** A validated bare addr-spec (never a display name) — callers validate before setting. */
  replyTo?: string;
  emailType: string;
  /** Extra headers (`unsubscribeHeaders`). The automatic-mail headers are added for every message. */
  headers?: Record<string, string>;
  /** A person wrote and sent this mail: it leaves without the automatic-mail headers. */
  byPerson?: boolean;
  attachments?: { filename: string; content: Buffer }[];
  /**
   * Jsonb-safe refs for enqueued messages: the `email.send` handler must resolve each fileKey into `attachments`
   * first. The transport reads only `attachments`.
   */
  attachmentKeys?: { filename: string; fileKey: string }[];
  /** The caller's retry key: Resend drops a second send with the same key for 24 hours. Never sent over SMTP. */
  idempotencyKey?: string;
}

export interface SendResult {
  outcome: "accepted" | "delivered_pending" | "suppressed";
  /** smtp only: host of the relay that returned 250 (recorded in the audit event). */
  relay?: string;
  /**
   * The provider's id for the message, when it gave one: Resend's email id (`email_id` in its reports), or
   * nodemailer's Message-ID. Absent for `none`.
   */
  messageId?: string;
}

export interface MailBackendConfig {
  EMAIL_BACKEND: "smtp" | "resend" | "none";
  SMTP_URL?: string;
  RESEND_API_KEY?: string;
}

export interface SmtpMailOptions {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  /** A sender-generated SMTP Message-ID to correlate inbound replies. */
  messageId?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: Buffer }[];
}

export interface SmtpTransportLike {
  sendMail(options: SmtpMailOptions): Promise<unknown>;
}

export type SmtpFactory = (smtpUrl: string) => SmtpTransportLike;

/**
 * Correlation tags, echoed back by the webhooks, must be `[A-Za-z0-9_-]`. Resend takes one address or an array,
 * never a comma-joined string, which it would parse as one malformed address: set `resendFanOut` to split one.
 */
export interface ResendMailOptions extends Omit<SmtpMailOptions, "to" | "replyTo" | "messageId"> {
  to: string | string[];
  /** Resend's wire field; a product's default factory maps it onto the SDK's camelCase `replyTo`. */
  reply_to?: string[];
  tags?: { name: string; value: string }[];
  /** Passed through to `sendResendEmail`, never onto the wire. */
  byPerson?: boolean;
}

export interface ResendClientLike {
  emails: {
    /** `options` is the SDK's own second argument: the retry key travels there, never in the mail. */
    send(payload: ResendMailOptions, options?: { idempotencyKey?: string }): Promise<{
      data: { id: string } | null;
      error: { message: string } | null;
    }>;
  };
}

export type ResendFactory = (apiKey: string) => ResendClientLike;

export interface MailTransportOptions<M extends MailMessage> {
  /** The product's env getter — this package never reads `process.env`. */
  config: () => MailBackendConfig;
  /** The product's From. It is handed the message, for a product whose From differs from one to the next. */
  fromAddress: (msg: M) => string;
  /** Resend correlation tags for this product's ids. */
  tagsFor: (msg: M) => { name: string; value: string }[];
  smtpFactory: SmtpFactory;
  /** Defaults to `resendFetchClient`, the shared REST driver. */
  resendFactory?: ResendFactory;
  /** Called after a `none`-backend message is recorded (Pampas' EMAIL_FILE_DIR jsonl seam). */
  onSuppressed?: (msg: M, from: string) => void;
  /** Split a comma-joined `to` into an address array for Resend. */
  resendFanOut?: boolean;
  /**
   * True while a `none`-backend message lands in a mailbox someone reads. Then `configured()` is true and `deliver`
   * counts a suppressed message as captured.
   */
  captured?: () => boolean;
}

export interface MailTransport<M extends MailMessage> {
  sendMail(msg: M): Promise<SendResult>;
  /** Whether a message reaches anyone (`mailConfigured`): ask before a screen promises a send. */
  configured(): boolean;
  /** `sendMail`, read honestly (`mailOutcome`): with no mail service, `{ sent: false, reason: "no_transport" }`. */
  deliver(msg: M): Promise<MailOutcome>;
  /** backend `none`: every suppressed message, newest last. */
  sentMailbox: Array<M & { from: string }>;
  clearSentMailbox(): void;
  setSmtpFactoryForTests(factory?: SmtpFactory): void;
  setResendFactoryForTests(factory?: ResendFactory): void;
}

export function createMailTransport<M extends MailMessage>(
  opts: MailTransportOptions<M>,
): MailTransport<M> {
  const sentMailbox: Array<M & { from: string }> = [];
  let smtpFactory = opts.smtpFactory;
  const defaultResendFactory: ResendFactory = opts.resendFactory ?? ((apiKey) => resendFetchClient(apiKey));
  let resendFactory = defaultResendFactory;

  async function sendMail(msg: M): Promise<SendResult> {
    const e = opts.config();
    const finished = finishMail(msg, { byPerson: msg.byPerson });
    const replyTo = msg.replyTo ?? defaultReplyTo(msg.byPerson);
    const options: SmtpMailOptions = {
      from: opts.fromAddress(msg),
      to: msg.to,
      subject: finished.subject,
      html: msg.html,
      text: finished.text,
      ...(replyTo ? { replyTo } : {}),
      headers: finished.headers,
      attachments: msg.attachments,
    };

    switch (e.EMAIL_BACKEND) {
      case "none": {
        sentMailbox.push({ ...msg, from: options.from });
        opts.onSuppressed?.(msg, options.from);
        return { outcome: "suppressed" };
      }
      case "smtp": {
        const smtpUrl = e.SMTP_URL;
        if (!smtpUrl) throw new Error("SMTP_URL required when EMAIL_BACKEND=smtp");
        if (msg.messageId) options.messageId = msg.messageId;
        const info = await smtpFactory(smtpUrl).sendMail(options); // resolves only on next-hop 250
        const messageId = (info as { messageId?: unknown } | null | undefined)?.messageId;
        return {
          outcome: "accepted",
          relay: new URL(smtpUrl).hostname,
          ...(typeof messageId === "string" && messageId ? { messageId } : {}),
        };
      }
      case "resend": {
        const apiKey = e.RESEND_API_KEY;
        if (!apiKey) throw new Error("RESEND_API_KEY required when EMAIL_BACKEND=resend");
        const to =
          opts.resendFanOut && msg.to.includes(",")
            ? msg.to.split(",").map((a) => a.trim()).filter(Boolean)
            : msg.to;
        const { replyTo, ...base } = options;
        const res = await resendFactory(apiKey).emails.send(
          {
            ...base,
            to,
            tags: opts.tagsFor(msg),
            ...(replyTo ? { reply_to: [replyTo] } : {}),
            ...(msg.byPerson ? { byPerson: true } : {}),
          },
          ...(msg.idempotencyKey ? [{ idempotencyKey: msg.idempotencyKey }] : []),
        );
        if (res.error) throw new Error(`resend: ${res.error.message}`);
        return { outcome: "delivered_pending", ...(res.data?.id ? { messageId: res.data.id } : {}) };
      }
    }
  }

  const captured = () => opts.captured?.() === true;

  return {
    sendMail,
    configured: () => mailConfigured(opts.config(), { captured: captured() }),
    deliver: async (msg) => mailOutcome(await sendMail(msg), { captured: captured() }),
    sentMailbox,
    clearSentMailbox: () => {
      sentMailbox.length = 0;
    },
    setSmtpFactoryForTests: (factory) => {
      smtpFactory = factory ?? opts.smtpFactory;
    },
    setResendFactoryForTests: (factory) => {
      resendFactory = factory ?? defaultResendFactory;
    },
  };
}
