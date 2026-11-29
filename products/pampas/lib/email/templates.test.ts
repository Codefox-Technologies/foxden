import { describe, expect, it, vi } from "vitest";

// The templates are pure but for one default: the company's brand, read from Codefox Admin when it is connected.
// Nothing is connected here, and the tests that care pass a brand in.
vi.mock("@/lib/config/org", () => ({ workspaceBrand: () => null }));

import { headerLine, renderNoticeEmail, renderNotifyEmail } from "./templates";

describe("email templates", () => {
  it("headerLine strips CR/LF and control chars and caps at 200", () => {
    expect(headerLine("Hello\r\nBcc: x@y.z")).toBe("Hello Bcc: x@y.z");
    expect(headerLine("a".repeat(300))).toHaveLength(200);
  });

  it("headerLine strips C0 control characters and DEL, not just CR/LF", () => {
    expect(headerLine("Hi\x00\x07\x1bthere\x7f!")).toBe("Hithere!");
  });

  it("renders subject with piping, escapes HTML in answers, includes the deep link", () => {
    const out = renderNotifyEmail({
      form: { id: "frm_1", name: "Contact" },
      definition: { fields: [{ id: "name", key: "name", type: "short_text", label: "Name" }, { id: "msg", key: "msg", type: "long_text", label: "Message" }] } as never,
      response: { id: "rsp_1", submittedAt: new Date("2026-08-20T10:00:00Z") },
      answers: [{ fieldId: "name", fieldKey: "name", value: "Ada", text: "Ada" }, { fieldId: "msg", fieldKey: "msg", value: "<b>hi</b>", text: "<b>hi</b>" }],
      subjectTemplate: "@{field.name|New response}", orgName: "Codefox", deepLink: "https://forms.example/forms/frm_1/responses/rsp_1",
    });
    expect(out.subject).toBe("[Contact] Ada");
    expect(out.html).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(out.html).not.toContain("<b>hi</b>");
    expect(out.html).toContain("https://forms.example/forms/frm_1/responses/rsp_1");
    expect(out.text).toContain("Message: <b>hi</b>");
  });

  it("keeps the assembled subject header-safe even when a piped answer carries a CRLF header-injection attempt", () => {
    const out = renderNotifyEmail({
      form: { id: "frm_1", name: "Contact" },
      definition: { fields: [{ id: "name", key: "name", type: "short_text", label: "Name" }] } as never,
      response: { id: "rsp_1", submittedAt: new Date("2026-08-20T10:00:00Z") },
      answers: [{ fieldId: "name", fieldKey: "name", value: "Ada\r\nBcc: attacker@evil.com", text: "Ada\r\nBcc: attacker@evil.com" }],
      subjectTemplate: "@{field.name|New response}", orgName: "Codefox", deepLink: "https://forms.example/forms/frm_1/responses/rsp_1",
    });
    expect(out.subject).not.toMatch(/[\r\n]/);
    expect(out.subject).toBe("[Contact] Ada Bcc: attacker@evil.com");
  });
});

describe("renderNoticeEmail", () => {
  const url = "https://forms.example/forms/frm_1/responses/rsp_1";

  it("escapes a form name in the body and keeps the subject one header-safe line", () => {
    const out = renderNoticeEmail({ event: "response.spam", formName: "<b>Hi</b>\r\nBcc: x@y.z", orgName: "Codefox", url });
    expect(out.subject).not.toMatch(/[\r\n]/);
    expect(out.html).not.toContain("<b>Hi</b>");
  });
});
