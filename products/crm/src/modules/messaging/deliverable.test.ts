import { lintReport } from "@codefox/shared/email/lint.ts";
import { finishMail } from "@codefox/shared/email/envelope.ts";
import { beforeAll, describe, expect, it } from "vitest";
import { viewEmailCopy } from "@/modules/document-views/push";
import { noticeEmailCopy } from "@/modules/notifications/email";
import { referralAlertBody, referralAlertSubject, type ReferralAlert } from "@/modules/portal/referral-alert";
import { staffMail } from "./layout";

/**
 * Every mail Fennec builds, read the way a spam filter and a careful reader would (`lintEmail`,
 * @codefox/shared/email/lint). A new mail is added to this list with the change that introduces it.
 */
beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  // Any 32 characters do: nothing here signs anything. Repeated, so no scanner reads it as a key.
  process.env.APP_SECRET ??= "x".repeat(40);
  process.env.APP_ORIGIN = "https://crm.example.com";
});

const alert: ReferralAlert = {
  partnerName: "Stratix",
  firstName: "Thabo",
  lastName: "Nkosi",
  jobTitle: "CTO",
  company: "Vantage Logistics",
  email: "thabo@vantage-logistics.example",
  phone: "+27 82 555 1234",
  message: "Replacing a paper job card system before their audit in March.",
  dueAt: new Date("2026-09-17T15:00:00Z"),
  leadUrl: "https://crm.example.com/leads/lead_1",
};

describe("every Fennec mail passes the deliverability lint", () => {
  it("the referral alert", () => {
    expect(lintReport({ subject: referralAlertSubject(alert), ...referralAlertBody(alert) })).toEqual([]);
  });

  it("a bell notice", () => {
    expect(lintReport(noticeEmailCopy({ title: "New lead", body: "Ada (Acme)", href: "/leads/lead_1" }, "https://crm.example.com"))).toEqual([]);
    // With its way out, as the worker sends it.
    const stop = "https://crm.example.com/api/notifications/unsubscribe?t=usr_1.leads.mac";
    expect(lintReport(noticeEmailCopy({ title: "New lead", body: "Ada (Acme)", href: "/leads/lead_1" }, "https://crm.example.com", stop))).toEqual([]);
  });

  it("a document being opened", () => {
    const view = { who: "Matthew Adams", kind: "NDA", dealTitle: "Acme service", viewedAt: new Date("2026-09-21T22:14:00Z"), dealUrl: "https://crm.example.com/deals/dl_1" };
    expect(lintReport(viewEmailCopy(view, "UTC"))).toEqual([]);
  });

  it.each(["invite", "reset"] as const)("the partner portal's %s", async (kind) => {
    const { body } = await import("@/modules/portal/mail");
    const mail = body(
      { brandId: "brd_1", to: "pat@partner.example", name: "Pat Partner", partnerName: "Stratix", kind, link: "https://crm.example.com/portal/set-password?token=abc", expiresAt: new Date("2026-10-06T00:00:00Z") },
      "Acme LLC",
      { leadNoun: ["Lead", "Leads"] },
    );
    expect(lintReport(mail)).toEqual([]);
    // The client's mail, not ours: no product name and no byline on it.
    expect(`${mail.html}${mail.text}`).not.toMatch(/fennec|codefox/i);
  });

  it("a staff mail carries the suite's byline", () => {
    expect(staffMail({ title: "t", body: ["b"] }).text).toContain("Sent with Fennec, by Codefox");
  });

  it("a template written as HTML only still leaves with a text part and its way out", () => {
    // What the worker sends for a sequence step whose template has no text body: the transport finishes it.
    const html = '<p>Hello Ada,</p><p>Shall we talk on Tuesday?</p><p><a href="https://crm.example.com/api/unsubscribe?t=c_1.abc">Unsubscribe from these emails</a></p>';
    const sent = finishMail({ subject: "A quick question", html, headers: { "List-Unsubscribe": "<https://crm.example.com/api/unsubscribe?t=c_1.abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } }, { byPerson: true });
    expect(sent.text).toBe("Hello Ada,\n\nShall we talk on Tuesday?\n\nUnsubscribe from these emails (https://crm.example.com/api/unsubscribe?t=c_1.abc)");
    expect(lintReport({ ...sent, optOut: true })).toEqual([]);
    expect(sent.headers).not.toHaveProperty("Auto-Submitted");
  });
});
