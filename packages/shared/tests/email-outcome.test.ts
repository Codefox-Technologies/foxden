import { describe, expect, it } from "vitest";
import { MAIL_OFF_COPY, mailConfigured, mailOutcome } from "../src/email/outcome.ts";
import { createMailTransport, type MailBackendConfig, type MailMessage } from "../src/email/transport.ts";

describe("mailConfigured", () => {
  it("is false with no mail service: the none backend, or no key at all", () => {
    expect(mailConfigured({ EMAIL_BACKEND: "none" })).toBe(false);
    expect(mailConfigured({})).toBe(false);
  });

  it("an explicit none stays off whatever keys are present", () => {
    expect(mailConfigured({ EMAIL_BACKEND: "none", RESEND_API_KEY: "re_x", SMTP_URL: "smtp://relay" })).toBe(false);
  });

  it("is true for smtp or resend, explicit or inferred from the key that is set", () => {
    expect(mailConfigured({ EMAIL_BACKEND: "smtp", SMTP_URL: "smtp://relay" })).toBe(true);
    expect(mailConfigured({ EMAIL_BACKEND: "resend", RESEND_API_KEY: "re_x" })).toBe(true);
    expect(mailConfigured({ RESEND_API_KEY: "re_x" })).toBe(true);
    expect(mailConfigured({ SMTP_URL: "smtp://relay" })).toBe(true);
    // A backend named without its key sends nothing (the Setup page calls it misconfigured).
    expect(mailConfigured({ EMAIL_BACKEND: "resend" })).toBe(false);
    expect(mailConfigured({ EMAIL_BACKEND: "smtp", SMTP_URL: " " })).toBe(false);
  });

  it("is true while a test mailbox captures the mail", () => {
    expect(mailConfigured({ EMAIL_BACKEND: "none" }, { captured: true })).toBe(true);
  });
});

describe("mailOutcome", () => {
  it("a suppressed message did not go out", () => {
    expect(mailOutcome({ outcome: "suppressed" })).toEqual({ sent: false, reason: "no_transport" });
  });

  it("a captured one counts as sent, for the test suites that read the mailbox", () => {
    expect(mailOutcome({ outcome: "suppressed" }, { captured: true })).toEqual({ sent: true, outcome: "captured" });
  });

  it("accepted and delivered_pending are sent, the relay kept", () => {
    expect(mailOutcome({ outcome: "accepted", relay: "relay.example" })).toEqual({ sent: true, outcome: "accepted", relay: "relay.example" });
    expect(mailOutcome({ outcome: "delivered_pending" })).toEqual({ sent: true, outcome: "delivered_pending" });
  });
});

describe("MAIL_OFF_COPY", () => {
  it("is one plain sentence with no em dash", () => {
    expect(MAIL_OFF_COPY).toBe("No mail service is set up, so no email went out.");
    expect(MAIL_OFF_COPY).not.toContain("—");
  });
});

describe("createMailTransport: configured and deliver", () => {
  const msg: MailMessage = { to: "a@x.com", subject: "s", html: "<p>h</p>", text: "h", emailType: "invite" };
  const make = (config: MailBackendConfig, captured?: () => boolean) =>
    createMailTransport<MailMessage>({
      config: () => config,
      fromAddress: () => "forms@acme.example",
      tagsFor: () => [],
      smtpFactory: () => ({ sendMail: async () => undefined }),
      ...(captured ? { captured } : {}),
    });

  it("with no mail service: not configured, and deliver says nothing went out", async () => {
    const t = make({ EMAIL_BACKEND: "none" });
    expect(t.configured()).toBe(false);
    expect(await t.deliver(msg)).toEqual({ sent: false, reason: "no_transport" });
  });

  it("with a captured test mailbox: configured, and deliver counts it", async () => {
    const t = make({ EMAIL_BACKEND: "none" }, () => true);
    expect(t.configured()).toBe(true);
    expect(await t.deliver(msg)).toEqual({ sent: true, outcome: "captured" });
    expect(t.sentMailbox).toHaveLength(1);
  });

  it("with smtp: configured, and deliver reports acceptance", async () => {
    const t = make({ EMAIL_BACKEND: "smtp", SMTP_URL: "smtp://relay.example:587" });
    expect(t.configured()).toBe(true);
    expect(await t.deliver(msg)).toEqual({ sent: true, outcome: "accepted", relay: "relay.example" });
  });
});
