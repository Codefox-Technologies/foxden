/**
 * Email transport seam. One entry point — sendMail() — behind which the
 * configured backend (EMAIL_BACKEND) does the work:
 *
 * - `smtp`:   nodemailer over SMTP_URL. Outcome `accepted` — the next hop
 *             returned 250; we claim relay acceptance, never delivery
 *             (spec §7 honesty).
 * - `resend`: Resend API. Outcome `delivered_pending` — delivery/bounce
 *             events arrive later via webhook (Plan 4), so no audit event
 *             is fabricated at send time.
 * - `none`:   tests/dev. Outcome `suppressed`; the message lands in the
 *             in-memory `sentMailbox` for assertions.
 *
 * This package holds the switch and the seams. The SMTP driver arrives as
 * `smtpFactory` (nodemailer in Corsac and Pampas), so no consumer has to
 * alias a mail library into the shared symlink (AGENTS.md "optional peer
 * deps resolve to the CONSUMER's copy"). Resend needs no library: when no
 * `resendFactory` is given, `resendFetchClient` (./resend.ts, one `fetch`)
 * is the driver. Env reads stay in the product — `config` is a getter it
 * supplies.
 *
 * Whatever the backend, a message is finished first (`finishMail`,
 * ./envelope.ts): a subject on one line, a text part, and the headers that
 * say a machine sent it.
 */

import { finishMail } from "./envelope.ts";
import { mailConfigured, mailOutcome, type MailOutcome } from "./outcome.ts";
import { resendFetchClient } from "./resend.ts";

export { MAIL_OFF_COPY, mailConfigured, mailOutcome, type MailOutcome } from "./outcome.ts";

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** A validated bare addr-spec (never a display name) — callers validate before setting. */
  replyTo?: string;
  emailType: string;
  /** Extra headers (`unsubscribeHeaders`). The automatic-mail headers are added for every message. */
  headers?: Record<string, string>;
  /** A person wrote and sent this mail: it leaves without the automatic-mail headers. */
  byPerson?: boolean;
  attachments?: { filename: string; content: Buffer }[];
  /**
   * Jsonb-safe attachment refs for enqueued messages: the `email.send`
   * handler resolves each fileKey via getObject into `attachments` before
   * sendMail. The transport itself only ever reads `attachments`.
   */
  attachmentKeys?: { filename: string; fileKey: string }[];
}

export interface SendResult {
  outcome: "accepted" | "delivered_pending" | "suppressed";
  /** smtp only: host of the relay that returned 250 (recorded in the audit event). */
  relay?: string;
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
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: Buffer }[];
}

export interface SmtpTransportLike {
  sendMail(options: SmtpMailOptions): Promise<unknown>;
}

export type SmtpFactory = (smtpUrl: string) => SmtpTransportLike;

/**
 * Resend-only: correlation tags echoed back by delivery/bounce webhooks
 * (/api/hooks/email recovers our ids from them). nanoid ids and our
 * snake_case emailTypes are already tag-safe `[A-Za-z0-9_-]`.
 *
 * `to` is widened to `string | string[]`: Resend's API accepts a bare
 * address or an array of addresses — never a single comma-joined string
 * (that would be parsed as one malformed address). A caller that fans out
 * builds MailMessage.to as a comma-joined string (so nodemailer's
 * address-list parsing "just works" for smtp) and sets `resendFanOut`,
 * which splits it back apart below.
 */
export interface ResendMailOptions extends Omit<SmtpMailOptions, "to" | "replyTo"> {
  to: string | string[];
  /** Resend's wire field; a product's default factory maps it onto the SDK's camelCase `replyTo`. */
  reply_to?: string[];
  tags?: { name: string; value: string }[];
  /** Passed through to `sendResendEmail`, never onto the wire. */
  byPerson?: boolean;
}

export interface ResendClientLike {
  emails: {
    send(payload: ResendMailOptions): Promise<{
      data: { id: string } | null;
      error: { message: string } | null;
    }>;
  };
}

export type ResendFactory = (apiKey: string) => ResendClientLike;

export interface MailTransportOptions<M extends MailMessage> {
  /** The product's env getter — this package never reads `process.env`. */
  config: () => MailBackendConfig;
  /** The product's From, derived from its own env (EMAIL_FROM, ORG_NAME, BASE_URL). */
  fromAddress: () => string;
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
   * True while a `none`-backend message lands in a mailbox someone reads (a test seam such as Pampas'
   * EMAIL_FILE_DIR). Then `configured()` is true and `deliver` counts a suppressed message as captured.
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
    const options: SmtpMailOptions = {
      from: opts.fromAddress(),
      to: msg.to,
      subject: finished.subject,
      html: msg.html,
      text: finished.text,
      ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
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
        await smtpFactory(smtpUrl).sendMail(options); // resolves only on next-hop 250
        return { outcome: "accepted", relay: new URL(smtpUrl).hostname };
      }
      case "resend": {
        const apiKey = e.RESEND_API_KEY;
        if (!apiKey) throw new Error("RESEND_API_KEY required when EMAIL_BACKEND=resend");
        const to =
          opts.resendFanOut && msg.to.includes(",")
            ? msg.to.split(",").map((a) => a.trim()).filter(Boolean)
            : msg.to;
        const { replyTo, ...base } = options;
        const res = await resendFactory(apiKey).emails.send({
          ...base,
          to,
          tags: opts.tagsFor(msg),
          ...(replyTo ? { reply_to: [replyTo] } : {}),
          ...(msg.byPerson ? { byPerson: true } : {}),
        });
        if (res.error) throw new Error(`resend: ${res.error.message}`);
        return { outcome: "delivered_pending" };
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
