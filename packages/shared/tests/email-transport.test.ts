import { describe, expect, it } from "vitest";
import {
  createMailTransport,
  type MailBackendConfig,
  type MailMessage,
  type ResendMailOptions,
  type SmtpMailOptions,
} from "../src/email/transport.ts";

interface TestMessage extends MailMessage {
  documentId?: string;
}

function harness(overrides: Partial<MailBackendConfig> = {}, extra: Record<string, unknown> = {}) {
  const config: MailBackendConfig = {
    EMAIL_BACKEND: "none",
    SMTP_URL: undefined,
    RESEND_API_KEY: undefined,
    ...overrides,
  };
  const smtpSeen: SmtpMailOptions[] = [];
  const smtpUrls: string[] = [];
  const resendSeen: ResendMailOptions[] = [];
  const t = createMailTransport<TestMessage>({
    config: () => config,
    fromAddress: () => '"Acme" <corsac@acme.example>',
    tagsFor: (msg) => [
      ...(msg.documentId ? [{ name: "document_id", value: msg.documentId }] : []),
      { name: "email_type", value: msg.emailType },
    ],
    smtpFactory: (url) => {
      smtpUrls.push(url);
      return {
        sendMail: async (o) => {
          smtpSeen.push(o);
        },
      };
    },
    resendFactory: () => ({
      emails: {
        send: async (p) => {
          resendSeen.push(p);
          return { data: { id: "em_1" }, error: null };
        },
      },
    }),
    ...extra,
  });
  return { t, config, smtpSeen, smtpUrls, resendSeen };
}

const msg: TestMessage = {
  to: "a@x.com",
  subject: "s",
  html: "<p>h</p>",
  text: "h",
  emailType: "invite",
};

describe("createMailTransport — backend none", () => {
  it("suppresses, records in the mailbox with the From, and clears", async () => {
    const { t } = harness();
    expect(await t.sendMail(msg)).toEqual({ outcome: "suppressed" });
    expect(t.sentMailbox).toHaveLength(1);
    expect(t.sentMailbox[0]).toMatchObject({ to: "a@x.com", from: '"Acme" <corsac@acme.example>' });
    t.clearSentMailbox();
    expect(t.sentMailbox).toHaveLength(0);
  });

  it("calls onSuppressed with the message and the From (EMAIL_FILE_DIR seam)", async () => {
    const seen: Array<[TestMessage, string]> = [];
    const { t } = harness({}, { onSuppressed: (m: TestMessage, f: string) => seen.push([m, f]) });
    await t.sendMail(msg);
    expect(seen).toEqual([[msg, '"Acme" <corsac@acme.example>']]);
  });
});

describe("createMailTransport — backend smtp", () => {
  it("builds from SMTP_URL, sends, reports accepted with the relay host", async () => {
    const { t, smtpSeen, smtpUrls } = harness({
      EMAIL_BACKEND: "smtp",
      SMTP_URL: "smtp://mail.internal:25",
    });
    expect(await t.sendMail(msg)).toEqual({ outcome: "accepted", relay: "mail.internal" });
    expect(smtpUrls).toEqual(["smtp://mail.internal:25"]);
    expect(smtpSeen[0]).toMatchObject({ from: '"Acme" <corsac@acme.example>', to: "a@x.com" });
    expect(smtpSeen[0]).not.toHaveProperty("tags"); // correlation tags are resend-only
    expect(smtpSeen[0]).not.toHaveProperty("replyTo"); // absent, not undefined
    expect(t.sentMailbox).toHaveLength(0);
  });

  it("throws when SMTP_URL is unset", async () => {
    const { t } = harness({ EMAIL_BACKEND: "smtp" });
    await expect(t.sendMail(msg)).rejects.toThrow(/SMTP_URL required/);
  });
});

describe("createMailTransport — backend resend", () => {
  const cfg = { EMAIL_BACKEND: "resend" as const, RESEND_API_KEY: "re_test_123" };

  it("sends via the client and reports delivered_pending (no audit event yet)", async () => {
    const { t, resendSeen } = harness(cfg);
    expect(await t.sendMail(msg)).toEqual({ outcome: "delivered_pending" });
    expect(resendSeen[0]).toMatchObject({ from: '"Acme" <corsac@acme.example>', to: "a@x.com" });
  });

  it("keeps a comma-joined `to` intact unless resendFanOut is set", async () => {
    const { t, resendSeen } = harness(cfg);
    await t.sendMail({ ...msg, to: "a@x.com, b@y.com" });
    expect(resendSeen[0]?.to).toBe("a@x.com, b@y.com");
  });

  it("splits a comma-joined `to` into an array when resendFanOut is set", async () => {
    const { t, resendSeen } = harness(cfg, { resendFanOut: true });
    await t.sendMail({ ...msg, to: "a@x.com, b@y.com ," });
    expect(resendSeen[0]?.to).toEqual(["a@x.com", "b@y.com"]);
  });

  it("throws when RESEND_API_KEY is unset", async () => {
    const { t } = harness({ EMAIL_BACKEND: "resend" });
    await expect(t.sendMail(msg)).rejects.toThrow(/RESEND_API_KEY required/);
  });

  it("rejects when the Resend API reports an error (job retries)", async () => {
    const { t } = harness(cfg, {
      resendFactory: () => ({
        emails: { send: async () => ({ data: null, error: { message: "rate limited" } }) },
      }),
    });
    await expect(t.sendMail(msg)).rejects.toThrow(/resend: rate limited/);
  });
});
