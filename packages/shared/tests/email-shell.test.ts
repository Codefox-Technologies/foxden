import { describe, expect, it } from "vitest";
import { DEN } from "../src/email/brand-tokens.ts";
import {
  emailShell,
  productEmailBrand,
  readableOn,
  resolveEmailBrand,
} from "../src/email/shell.ts";

describe("emailShell", () => {
  const brand = productEmailBrand("corsac", { name: "Corsac Sign" });

  it("has no CSS variable, no external stylesheet and no script", () => {
    const html = emailShell({ brand, title: "t", bodyHtml: "", action: { url: "https://x.test", label: "Go" } });
    expect(html).not.toMatch(/var\(|<link|<script|@import|url\(/i);
    expect(html).toMatch(/<table role="presentation"/);
  });

  it("escapes text it is given and nothing else", () => {
    const html = emailShell({
      brand: { ...brand, name: "<b>N</b>" },
      preheader: "<i>p</i>",
      title: "<script>1</script>",
      bodyHtml: "<p>trusted</p>",
      action: { url: 'https://x.test/?a="1"&b=2', label: "<Go>" },
      footer: ["<u>f</u>"],
    });
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>N</b>");
    expect(html).not.toContain("<u>f</u>");
    expect(html).toContain("&lt;Go&gt;");
    expect(html).toContain("a=&quot;1&quot;&amp;b=2");
    expect(html).toContain("<p>trusted</p>");
  });

  it("omits the preheader, the action and the fallback line when not given", () => {
    const html = emailShell({ brand, title: "t", bodyHtml: "" });
    expect(html).not.toContain("display:none");
    expect(html).not.toContain("<a ");
  });
});

describe("brands", () => {
  it("an organisation accent over the product's, with readable text on it", () => {
    const base = productEmailBrand("pampas", { name: "Pampas Forms" });
    const org = resolveEmailBrand({ accent: "#FFEE00" }, base);
    expect(org.accent).toBe("#FFEE00");
    expect(org.onAccent).toBe(DEN.ink);
    expect(readableOn("#102030")).toBe(DEN.surface);
    expect(org.name).toBe("Pampas Forms");
  });

  it("drops an accent that is not #rrggbb and a name that is blank", () => {
    const base = productEmailBrand("pampas", { name: "Pampas Forms" });
    const org = resolveEmailBrand({ accent: "red; background:url(x)", name: "  " }, base);
    expect(org.accent).toBe(base.accent);
    expect(org.name).toBe("Pampas Forms");
    expect(resolveEmailBrand(null, base)).toBe(base);
  });
});
