import { describe, expect, it, vi } from "vitest";

// respondent.ts imports @/lib/db/client, which parses env and creates the
// postgres pool at import time (it never connects until a query runs — these
// tests only exercise the pure template functions). Hoisted so the stub env
// is in place before that import executes.
vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "respondent-template-unit-test-secret-32";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

import {
  renderAutoReplyEmail,
  renderInviteEmail,
  renderOtpEmail,
  renderReminderEmail,
  renderResumeEmail,
} from "./respondent";

describe("respondent email templates", () => {
  it("every template's subject is header-safe: a CRLF-injected form name comes out one-line and capped at 200", () => {
    const formName = "Contact\r\nBcc: attacker@evil.com" + "a".repeat(300);
    const outs = [
      renderInviteEmail({ formName, orgName: "Codefox", link: "https://forms.example/f/contact" }),
      renderReminderEmail({ formName, orgName: "Codefox", link: "https://forms.example/f/contact", stopUrl: "https://forms.example/stop/tok" }),
      renderOtpEmail({ formName, orgName: "Codefox", code: "123456" }),
      renderResumeEmail({ formName, orgName: "Codefox", resumeUrl: "https://forms.example/r/tok" }),
    ];
    for (const out of outs) {
      expect(out.subject).not.toMatch(/[\r\n]/);
      expect(out.subject.length).toBeLessThanOrEqual(200);
    }
  });

  it("invite: subject and body name the org and the form; the link is in html and text", () => {
    const out = renderInviteEmail({ formName: "Contact", orgName: "Codefox", link: "https://forms.example/f/contact" });
    expect(out.subject).toBe("[Contact] You're invited to respond");
    expect(out.html).toContain("Codefox has invited you to fill in");
    expect(out.text).toContain("Codefox has invited you to fill in");
    expect(out.html).toContain("https://forms.example/f/contact");
    expect(out.text).toContain("https://forms.example/f/contact");
  });

  it("reminder: subject fixed; html carries the form link and a labelled stop link", () => {
    const out = renderReminderEmail({ formName: "Contact", orgName: "Codefox", link: "https://forms.example/f/contact", stopUrl: "https://forms.example/stop/tok" });
    expect(out.subject).toBe("[Contact] A reminder to respond");
    expect(out.html).toContain("https://forms.example/f/contact");
    expect(out.html).toContain("https://forms.example/stop/tok");
    expect(out.html).toContain("Stop these reminders");
    expect(out.text).toContain("https://forms.example/stop/tok");
  });

  it("auto-reply: a test-mode response's subject starts [Test]; a real one's does not", () => {
    expect(renderAutoReplyEmail({ formName: "Contact", orgName: "Codefox", testMode: true }).subject).toBe("[Test] [Contact] We received your response");
    expect(renderAutoReplyEmail({ formName: "Contact", orgName: "Codefox" }).subject).toBe("[Contact] We received your response");
  });

  it("otp: the code is in html and text bodies and NEVER in the subject", () => {
    const out = renderOtpEmail({ formName: "Contact", orgName: "Codefox", code: "123456" });
    expect(out.subject).toBe("[Contact] Your verification code");
    expect(out.subject).not.toContain("123456");
    expect(out.html).toContain("123456");
    expect(out.text).toContain("123456");
    expect(out.html).toContain("expires in 10 minutes");
    expect(out.html).toContain("ignore it");
  });

  it("resume is the fixed template: form name and resume link only, nothing else leaks in", () => {
    const probe = "PROBE_RESPONDENT_CONTENT_9f3a";
    const out = renderResumeEmail({ formName: "Contact", orgName: "Codefox", resumeUrl: "https://forms.example/r/tok" });
    expect(out.subject).toBe("[Contact] Continue your response");
    expect(out.html).toContain("Contact");
    expect(out.html).toContain("https://forms.example/r/tok");
    expect(out.text).toContain("Contact");
    expect(out.text).toContain("https://forms.example/r/tok");
    expect(out.html).not.toContain(probe);
    expect(out.text).not.toContain(probe);
    expect(out.subject).not.toContain(probe);
  });

  it("resume says when the link stops working and carries no Pampas byline", () => {
    const out = renderResumeEmail({ formName: "Contact", orgName: "Codefox", resumeUrl: "https://forms.example/e/tok", expiresInDays: 14 });
    expect(out.text).toContain("14 days without a change");
    expect(out.text).not.toContain("Sent with");
    expect(out.html).not.toContain("Sent with");
  });
});
