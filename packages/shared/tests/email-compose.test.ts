import { describe, expect, it } from "vitest";
import { composeEmail } from "../src/email/compose.ts";
import { lintReport } from "../src/email/lint.ts";
import { productEmailBrand } from "../src/email/shell.ts";

const brand = productEmailBrand("library", { name: "Acme" });

describe("composeEmail", () => {
  const mail = composeEmail({
    brand,
    preheader: "Open it to read",
    title: "Ada shared \"Plan\" with you",
    body: [
      "Ada at Acme shared \"Plan\" with you.\nIt is two pages.",
      { code: "123 456" },
      { quote: "Line one\nLine two" },
      { heading: "Details" },
      { rows: [["Company", "Acme <Ltd>"], ["Site", "acme.example", "https://acme.example/"], ["Mobile", "+27 82 555 1234", "tel:+27825551234"]] },
      { list: ["First", "Second"] },
      { note: "The link works until 1 Dec 2026." },
      { html: "<p><em>own</em></p>", text: "own" },
    ],
    action: { url: "https://lib.example/s/abc", label: "Open it", fallbackLabel: "Or paste this address into your browser:" },
    footer: ["If you did not expect this, you can ignore it."],
    byline: "Vulpes Library",
  });

  it("says the same thing in both parts", () => {
    expect(mail.text).toBe(
      [
        "Ada at Acme shared \"Plan\" with you.\nIt is two pages.",
        "123 456",
        "> Line one\n> Line two",
        "Details",
        "Company: Acme <Ltd>\nSite: acme.example (https://acme.example/)\nMobile: +27 82 555 1234",
        "- First\n- Second",
        "The link works until 1 Dec 2026.",
        "own",
        "Open it: https://lib.example/s/abc",
        "If you did not expect this, you can ignore it.",
        "Sent with Vulpes Library, by Codefox",
      ].join("\n\n") + "\n",
    );
    for (const words of ["It is two pages.", "123 456", "Line one", "Details", "Acme &lt;Ltd&gt;", "First", "The link works until", "<em>own</em>", "Open it", "you can ignore it", "Codefox"]) {
      expect(mail.html, words).toContain(words);
    }
  });

  it("escapes what it is given, and keeps a paragraph's line break", () => {
    expect(mail.html).toContain("shared &quot;Plan&quot; with you.<br>It is two pages.");
    expect(mail.html).toContain('href="tel:+27825551234"');
    expect(composeEmail({ brand, title: "t", body: ["<script>1</script>"] }).html).not.toContain("<script>");
  });

  it("is a mail the lint has nothing to say about", () => {
    expect(lintReport({ subject: "Ada shared \"Plan\" with you", ...mail })).toEqual([]);
  });
});
