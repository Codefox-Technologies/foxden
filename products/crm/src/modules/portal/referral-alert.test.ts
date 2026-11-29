import { describe, expect, it } from "vitest";
import {
  referralAlertBody,
  referralAlertSubject,
  referralPushPayload,
  type ReferralAlert,
} from "./referral-alert";

const when = (d: Date) =>
  d.toLocaleString("en-GB", { timeZone: "UTC", weekday: "short", hour: "2-digit", minute: "2-digit" });

const alert: ReferralAlert = {
  partnerName: "Stratix",
  firstName: "Thabo",
  lastName: "Nkosi",
  jobTitle: "CTO",
  company: "Vantage Logistics",
  email: "thabo@vantage-logistics.co.za",
  phone: "+27 82 555 1234",
  message: "Replacing a paper job card system before their audit in March.",
  dueAt: new Date("2026-09-17T15:00:00Z"),
  leadUrl: "https://crm.example.com/leads/lead_1",
};

describe("the referral alert", () => {
  it("names the partner and the company in the subject, so it can be judged standing up", () => {
    expect(referralAlertSubject(alert)).toBe(
      "Referral from Stratix: Thabo Nkosi, CTO at Vantage Logistics",
    );
  });

  it("makes the mobile number dial and the address compose — the mail IS the call sheet", () => {
    // The craft of this whole section. Referrals arrive at 21:00 on a Sunday;
    // the thing that matters is being able to ring back from the same screen,
    // without a laptop and without opening the CRM.
    const { html } = referralAlertBody(alert, when);
    expect(html).toContain('href="tel:+27825551234"');
    expect(html).toContain('href="mailto:thabo@vantage-logistics.co.za"');
    // Spaces and dashes are stripped for the href and kept for the eye.
    expect(html).toContain(">+27 82 555 1234<");
  });

  it("carries the promise with a clock on it, not 'shortly'", () => {
    const { text, html } = referralAlertBody(alert, when);
    const due = when(alert.dueAt);
    expect(due).toMatch(/^Thu/); // a weekday and a time, not "shortly"
    expect(text).toContain(`Call them by ${due}`);
    expect(html).toContain(`Call them by ${due}`);
    expect(text).toContain("https://crm.example.com/leads/lead_1");
  });

  it("escapes what the partner typed, in the body and in the links", () => {
    // Every field here came off an external form. A name is not markup.
    const nasty = {
      ...alert,
      firstName: '<img src=x onerror="alert(1)">',
      company: 'Vantage" onmouseover="x',
      email: "a@b.co\"><script>",
      phone: '+27 82" onclick="x',
    };
    const { html } = referralAlertBody(nasty, when);
    // The invariant is that nothing the partner typed can become a TAG or close
    // an ATTRIBUTE. The words themselves may appear — escaped, as text, inert —
    // which is why this checks the escaping rather than grepping for "onerror".
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    // The quote that would have ended `href="tel:…"` is gone.
    expect(html).toContain('href="tel:+2782"');
    expect(html).toContain("Vantage&quot; onmouseover=&quot;x");
    // The subject is a header, not markup, so a tag in it is inert and escaping
    // it would only show a partner their own name with entities in it.
    expect(referralAlertSubject(nasty)).toContain("<img");
  });

  it("a newline in a name cannot forge a mail header", () => {
    // A subject is a header. A CR or LF ends it, and whatever follows becomes a
    // header of its own — which is how a name box on a public form becomes a Bcc.
    const injected = referralAlertSubject({
      ...alert,
      firstName: "Thabo\r\nBcc: everyone@example.com",
    });
    expect(injected).not.toContain("\n");
    expect(injected).not.toContain("\r");
    expect(injected).toContain("Bcc: everyone@example.com"); // inert, on one line
  });

  it("is readable when the optional halves are missing", () => {
    // A referral without a company or a mobile is still a referral, and the mail
    // must not render "undefined" or an empty row at somebody at 21:00.
    const bare: ReferralAlert = {
      ...alert,
      lastName: null,
      jobTitle: null,
      company: null,
      phone: null,
      message: null,
    };
    const { text, html } = referralAlertBody(bare, when);
    expect(referralAlertSubject(bare)).toBe("Referral from Stratix: Thabo");
    expect(text).not.toContain("undefined");
    expect(text).not.toContain("null");
    expect(html).not.toContain("tel:");
  });

  it("links back in this instance's word for a lead, and leaves the person's own words alone", () => {
    const opsLead = { ...alert, jobTitle: "Ops Lead" };
    expect(referralAlertBody(opsLead, when).html).toContain(">Open the lead</a>");
    const { html } = referralAlertBody(opsLead, when, ["Enquiry", "Enquiries"]);
    expect(html).toContain(">Open the enquiry</a>");
    // The template is renamed before the job title goes in, never after.
    expect(html).toContain("Ops Lead");
  });

  it("the push is its OWN notification, never the generic inbound-lead one", () => {
    // A referral that reads like an ordinary inbound lead gets read like one.
    const push = referralPushPayload(alert, when);
    expect(push.title).toBe("Stratix referred Thabo Nkosi");
    expect(push.title).not.toContain("New inbound lead");
    expect(push.body).toContain("Vantage Logistics");
    expect(push.body).toContain("Due back by");
  });
});
