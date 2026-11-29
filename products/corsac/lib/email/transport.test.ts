import { beforeEach, describe, expect, it, vi } from "vitest";

const fakeEnv = vi.hoisted(() => ({
  EMAIL_BACKEND: "none" as "smtp" | "resend" | "none",
  SMTP_URL: undefined as string | undefined,
  RESEND_API_KEY: undefined as string | undefined,
  EMAIL_FROM: undefined as string | undefined,
  ORG_NAME: "Acme Legal",
  BASE_URL: "https://sign.acme.example",
}));

vi.mock("@/lib/config/env", () => ({ env: () => fakeEnv }));

import {
  clearSentMailbox,
  type MailMessage,
  sendMail,
  sentMailbox,
  setResendFactoryForTests,
  setSmtpFactoryForTests,
} from "./transport";

function msg(): MailMessage {
  return { to: "a@x.com", subject: "s", html: "<p>h</p>", text: "h", emailType: "invite" };
}

beforeEach(() => {
  fakeEnv.EMAIL_BACKEND = "none";
  fakeEnv.SMTP_URL = undefined;
  fakeEnv.RESEND_API_KEY = undefined;
  fakeEnv.EMAIL_FROM = undefined;
  clearSentMailbox();
  setSmtpFactoryForTests();
  setResendFactoryForTests();
});

describe("email seam (backend none)", () => {
  it("suppresses and records", async () => {
    const r = await sendMail({
      to: "a@x.com", subject: "s", html: "<p>h</p>", text: "h", emailType: "invite",
    });
    expect(r.outcome).toBe("suppressed");
    expect(sentMailbox.at(-1)?.to).toBe("a@x.com");
  });
});

describe("email seam (backend smtp)", () => {
  it("builds the transport from SMTP_URL, sends the message, outcome accepted", async () => {
    fakeEnv.EMAIL_BACKEND = "smtp";
    fakeEnv.SMTP_URL = "smtp://mail.internal:25";
    const calls: { url?: string; mail?: Record<string, unknown> } = {};
    setSmtpFactoryForTests((smtpUrl) => {
      calls.url = smtpUrl;
      return {
        sendMail: async (opts) => {
          calls.mail = opts as unknown as Record<string, unknown>;
        },
      };
    });

    const r = await sendMail(msg());
    expect(r).toEqual({ outcome: "accepted", relay: "mail.internal" });
    expect(calls.url).toBe("smtp://mail.internal:25");
    expect(calls.mail).toMatchObject({
      from: 'Acme Legal <corsac@sign.acme.example>',
      to: "a@x.com",
      subject: "s",
      html: "<p>h</p>",
      text: "h",
    });
    expect(calls.mail).not.toHaveProperty("tags"); // correlation tags are resend-only
    expect(sentMailbox).toHaveLength(0);
  });
});

describe("email seam (backend resend)", () => {
  it("sends via the Resend client, outcome delivered_pending (no audit event yet)", async () => {
    fakeEnv.EMAIL_BACKEND = "resend";
    fakeEnv.RESEND_API_KEY = "re_test_123";
    const seen: Record<string, unknown>[] = [];
    setResendFactoryForTests((apiKey) => ({
      emails: {
        send: async (payload) => {
          seen.push({ apiKey, ...payload });
          return { data: { id: "em_1" }, error: null };
        },
      },
    }));

    const r = await sendMail(msg());
    expect(r.outcome).toBe("delivered_pending");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      apiKey: "re_test_123",
      from: 'Acme Legal <corsac@sign.acme.example>',
      to: "a@x.com",
      subject: "s",
    });
  });

  it("attaches document_id/recipient_id/email_type tags for webhook correlation", async () => {
    fakeEnv.EMAIL_BACKEND = "resend";
    fakeEnv.RESEND_API_KEY = "re_test_123";
    const seen: Record<string, unknown>[] = [];
    setResendFactoryForTests(() => ({
      emails: {
        send: async (payload) => {
          seen.push(payload as unknown as Record<string, unknown>);
          return { data: { id: "em_1" }, error: null };
        },
      },
    }));

    await sendMail({ ...msg(), documentId: "doc_A1", recipientId: "rcp_B2" });
    expect(seen[0].tags).toEqual([
      { name: "document_id", value: "doc_A1" },
      { name: "recipient_id", value: "rcp_B2" },
      { name: "email_type", value: "invite" },
    ]);
  });

  it("tags only email_type when document/recipient ids are absent (pre-creation OTP)", async () => {
    fakeEnv.EMAIL_BACKEND = "resend";
    fakeEnv.RESEND_API_KEY = "re_test_123";
    const seen: Record<string, unknown>[] = [];
    setResendFactoryForTests(() => ({
      emails: {
        send: async (payload) => {
          seen.push(payload as unknown as Record<string, unknown>);
          return { data: { id: "em_2" }, error: null };
        },
      },
    }));

    await sendMail(msg());
    expect(seen[0].tags).toEqual([{ name: "email_type", value: "invite" }]);
  });

  it("rejects when the Resend API reports an error (job retries)", async () => {
    fakeEnv.EMAIL_BACKEND = "resend";
    fakeEnv.RESEND_API_KEY = "re_test_123";
    setResendFactoryForTests(() => ({
      emails: {
        send: async () => ({ data: null, error: { message: "rate limited" } }),
      },
    }));

    await expect(sendMail(msg())).rejects.toThrow(/rate limited/);
  });
});
