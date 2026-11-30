import { describe, expect, it } from "vitest";
import { lintReport } from "@codefox/shared/email/lint.ts";
import { signInHtml, signInMail, signInSubject, signInText } from "./send";

describe("the sign-in mail names the company running the console", () => {
  it("a customer's install says its own name, not Codefox", () => {
    const text = signInText("https://admin.acme.test/x", "Acme");
    expect(text).toContain("Sign in: https://admin.acme.test/x");
    const html = signInHtml("https://admin.acme.test/x", "Acme");
    expect(html).toContain(">Acme &middot; Admin</span>");
    expect(html).toContain(">Sign in to Acme Admin</h1>");
    expect(`${html}${text}`).not.toContain("Codefox");
  });

  it("an owner-set name is escaped, never markup", () => {
    const html = signInHtml("https://admin.acme.test/x", 'Acme <b onclick="x">');
    expect(html).toContain("Acme &lt;b onclick=&quot;x&quot;&gt;");
    expect(html).not.toContain("<b onclick");
  });
});

describe("the sign-in mail is one a spam filter has nothing to say about", () => {
  it("passes the suite's deliverability lint", () => {
    expect(lintReport({ subject: "Your Acme Admin sign-in link", ...signInMail("https://admin.acme.test/api/auth/email/callback?token=abc", "Acme") })).toEqual([]);
  });
});

describe("the mail an invitee, or anyone on the way to a product, gets (launch test, 26 Nov 2026)", () => {
  const url = "https://admin.acme.test/api/auth/email/callback?token=abc";
  const brand = { accent: "#1d4ed8", logoUrl: "https://admin.acme.test/api/brand/logo?v=0123456789abcdef" };

  it("is about signing in to the company's apps, not to Admin, and wears the company's colour and logo", () => {
    const mail = signInMail(url, "Acme", { forConsole: false, brand });
    expect(signInSubject("Acme", false)).toBe("Your Acme sign-in link");
    expect(mail.html).toContain(">Sign in to Acme</h1>");
    expect(mail.text).toContain("Acme’s apps on Foxden");
    expect(`${mail.html}${mail.text}`).not.toContain("Admin");
    expect(mail.html).toContain("#1d4ed8");
    expect(mail.html).toContain(`src="${brand.logoUrl}"`);
    expect(lintReport({ subject: signInSubject("Acme", false), ...mail })).toEqual([]);
  });

  it("the console's own mail wears the company's brand too, and still passes the lint", () => {
    const mail = signInMail(url, "Acme", { forConsole: true, brand });
    expect(mail.html).toContain("#1d4ed8");
    expect(lintReport({ subject: signInSubject("Acme"), ...mail })).toEqual([]);
  });

  it("a company with no brand set, or a colour that is not one, gets Admin's own look with no image, and passes the lint", () => {
    const plain = signInMail(url, "Acme", { forConsole: false, brand: null });
    for (const mail of [
      plain,
      signInMail(url, "Acme", { forConsole: false, brand: { accent: null, logoUrl: null } }),
      signInMail(url, "Acme", { forConsole: false, brand: { accent: "red; background:url(x)", logoUrl: null } }),
    ]) {
      expect(mail.html).not.toContain("<img");
      expect(mail.html).not.toContain("url(x)");
      expect(mail.html).toBe(plain.html);
      expect(lintReport({ subject: signInSubject("Acme", false), ...mail })).toEqual([]);
    }
  });
});
