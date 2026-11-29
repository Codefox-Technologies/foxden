import { describe, expect, it, vi } from "vitest";
import { lintReport } from "@codefox/shared/email/lint.ts";

// respondent.ts imports @/lib/db/client, which parses env at import time (see respondent.test.ts).
vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "deliverable-template-unit-test-secret-32";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

import { renderAutoReplyEmail, renderInviteEmail, renderOtpEmail, renderReminderEmail, renderResumeEmail } from "./respondent";
import { renderDigestEmail, renderNoticeEmail, renderNotifyEmail, renderOwnerDigestEmail, type NoticeEvent } from "./templates";

/**
 * Every mail Pampas sends, read the way a spam filter and a careful reader would (`lintEmail`,
 * @codefox/shared/email/lint). A new template is added to this list with the change that introduces it.
 */
const base = "https://forms.example.test";
const form = { formName: "Contact", orgName: "Northstar Studio" };
const at = new Date("2026-08-20T10:00:00Z");
const events: NoticeEvent[] = ["response.submitted", "recipient.completed", "response.spam", "delivery.failed", "form.full", "form.busy"];

const mails: Record<string, { subject: string; html: string; text: string; headers?: Record<string, string>; optOut?: boolean }> = {
  invite: renderInviteEmail({ ...form, link: `${base}/f/contact` }),
  reminder: { ...renderReminderEmail({ ...form, link: `${base}/f/contact`, stopUrl: `${base}/stop/tok` }), optOut: true },
  otp: renderOtpEmail({ ...form, code: "123456" }),
  resume: renderResumeEmail({ ...form, resumeUrl: `${base}/r/tok` }),
  autoReply: renderAutoReplyEmail({ ...form, answers: [{ label: "Name", text: "Ada" }], rightsUrl: `${base}/rights/tok` }),
  notify: renderNotifyEmail({
    form: { id: "frm_1", name: "Contact" },
    definition: { fields: [{ id: "name", key: "name", type: "short_text", label: "Name" }] } as never,
    response: { id: "rsp_1", submittedAt: at },
    answers: [{ fieldId: "name", fieldKey: "name", value: "Ada", text: "Ada" }],
    orgName: form.orgName,
    deepLink: `${base}/forms/frm_1/responses/rsp_1`,
    files: [{ fieldKey: "att", name: "huge.mov", size: 11_000_000, url: `${base}/api/public/files/fil_b?exp=1&sig=x`, attach: false }],
  }),
  digest: renderDigestEmail({ ...form, count: 2, rows: [{ responseId: "rsp_1", submittedAt: at, deepLink: `${base}/forms/frm_1/responses/rsp_1` }, { responseId: "rsp_2", submittedAt: null, deepLink: `${base}/forms/frm_1/responses/rsp_2` }] }),
  ownerDigest: renderOwnerDigestEmail({ orgName: form.orgName, baseUrl: base, dead: [{ formName: "Contact", type: "webhook", count: 2 }], deletes: 1, ceiling: true, softLimits: ["Contact"], quotaPct: 85 }),
  ...Object.fromEntries(events.map((event) => [`notice ${event}`, renderNoticeEmail({ event, formName: "Contact", orgName: form.orgName, url: `${base}/forms/frm_1`, destination: "Webhook" })])),
};

describe("every Pampas mail passes the deliverability lint", () => {
  for (const [name, mail] of Object.entries(mails)) {
    it(name, () => {
      expect(lintReport(mail)).toEqual([]);
    });
  }

  it("a response's date reads as a date, not as a machine's timestamp", () => {
    expect(mails.notify!.text).toContain("Received 20 Aug 2026, 10:00 UTC");
    expect(mails.digest!.html).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});
