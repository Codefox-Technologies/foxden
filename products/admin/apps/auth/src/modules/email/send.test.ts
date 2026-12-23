import { describe, expect, it } from "vitest";
import { lintEmail } from "@codefox/shared/email/lint.ts";
import { parseAddresses } from "@/modules/invitations/people";
import { invitationMail, invitationSubject } from "./send";

describe("the invitation mail", () => {
  const url = "https://admin.acme.example/invite/0123456789abcdef";
  const context = { inviter: "Dana <b>Owner</b>", brand: null };

  for (const kind of ["invitation", "access"] as const) {
    it(`reads clean for a mail filter and a person (${kind})`, () => {
      const mail = invitationMail(url, "Acme", context, { kind, products: ["Fennec CRM", "Arctic Meet"] });
      expect(lintEmail({ subject: invitationSubject("Dana Owner", "Acme", kind), ...mail })).toEqual([]);
    });
  }

  it("says who invited them and what they can use, and never carries a typed name as markup", () => {
    const mail = invitationMail(url, "Acme", context, { kind: "invitation", products: ["Fennec CRM"] });
    expect(mail.text).toContain("Dana <b>Owner</b> invited you to Acme");
    expect(mail.text).toContain("Fennec CRM");
    expect(mail.text).toContain(url);
    expect(mail.html).not.toContain("<b>Owner</b>");
    expect(mail.html).toContain("&lt;b&gt;Owner&lt;/b&gt;");
  });
});

describe("a pasted list of people", () => {
  it("reads lines, commas and a mail program's Name <address>, once each", () => {
    expect(parseAddresses("Alex Rivera <Alex@Acme.com>, sam@acme.com;\nsam@acme.com\n  kim@acme.co.uk ")).toEqual({
      people: [
        { email: "alex@acme.com", name: "Alex Rivera" },
        { email: "sam@acme.com", name: null },
        { email: "kim@acme.co.uk", name: null },
      ],
      unreadable: [],
    });
  });

  it("shows what is not an address instead of dropping it", () => {
    expect(parseAddresses("sam@acme, kim@acme.com")).toEqual({ people: [{ email: "kim@acme.com", name: null }], unreadable: ["sam@acme"] });
  });
});
