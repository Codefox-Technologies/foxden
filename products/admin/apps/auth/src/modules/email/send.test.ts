import { describe, expect, it } from "vitest";
import { lintReport } from "@codefox/shared/email/lint.ts";
import { isProductSignIn, signInHtml, signInMail, signInText } from "./send";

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

describe("a sign-in started by a product does not talk about Admin", () => {
  it("is told apart by its return path", () => {
    expect(isProductSignIn("/api/authorize?client_id=fennec&state=x")).toBe(true);
    expect(isProductSignIn("/")).toBe(false);
    expect(isProductSignIn("/oauth/authorize?client_id=x")).toBe(false);
    expect(isProductSignIn(null)).toBe(false);
  });

  it("the mail names the company, not the console", () => {
    const { html, text } = signInMail("https://admin.acme.test/x", "Acme", true);
    expect(html).toContain(">Sign in to Acme</h1>");
    expect(`${html}${text}`).not.toContain("Admin");
  });
});
