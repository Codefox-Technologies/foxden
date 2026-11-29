import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CopilotMarkdown, parseBlocks, parseInline, plainText, safeHref } from "./markdown";

const html = (text: string) => renderToStaticMarkup(createElement(CopilotMarkdown, { text }));

describe("the copilot's markdown", () => {
  it("draws paragraphs, lists, bold, code and record links", () => {
    const out = html(
      "Two leads need you.\n\n- **[Thandi Nkosi](/leads/lead_1)** booked a call\n- `cnt_7` has no owner\n\n1. Call her\n2. Log it",
    );
    expect(out).toContain("<p>Two leads need you.</p>");
    expect(out).toContain('<ul class="list-disc');
    expect(out).toContain('<strong class="font-semibold text-foreground"><a class="');
    expect(out).toContain('href="/leads/lead_1">Thandi Nkosi</a></strong> booked a call</li>');
    expect(out).toContain("<code");
    expect(out).toContain('<ol class="list-decimal');
    expect(out).toContain("<li>Log it</li>");
  });

  it("never reads a reply as HTML", () => {
    const out = html('<img src=x onerror="alert(1)"> and <script>alert(2)</script> **<b>bold</b>**');
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(out).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
    expect(out).toContain("<strong");
    expect(out).toContain("&lt;b&gt;bold&lt;/b&gt;");
  });

  it("links only inside Fennec, and shows any other link as its label", () => {
    const refused = [
      ...["javascript:alert(1)", "https://evil.test/x", "//evil.test", "/\\evil.test", "data:text/html,hi", "/leads/a b"],
      // Same origin, but an endpoint that acts when followed, however it is spelled.
      ...["/api/integrations/google/connect", "/api/unsubscribe?t=1", "/API/auth/google/start", "/api"],
      ...["/oauth/authorize?client_id=x", "/leads/../api/unsubscribe", "/leads/%2E%2E/oauth/authorize"],
    ];
    for (const href of refused) expect(safeHref(href), href).toBeNull();
    expect(safeHref("/deals/dl_1?tab=paper#quotes")).toBe("/deals/dl_1?tab=paper#quotes");
    expect(safeHref("/settings/api-keys")).toBe("/settings/api-keys");
    const out = html("See [this](javascript:alert(1)), [that](https://evil.test) and [ours](/tasks).");
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("evil.test");
    expect(out).toContain("See this, that and ");
    expect(out).toContain('href="/tasks">ours</a>');
  });

  it("parses inline marks in order, nested inside bold", () => {
    expect(parseInline("a **b [c](/leads/lead_1)** d")).toEqual([
      { kind: "text", text: "a " },
      { kind: "bold", children: [{ kind: "text", text: "b " }, { kind: "link", label: "c", href: "/leads/lead_1" }] },
      { kind: "text", text: " d" },
    ]);
  });

  it("reads out the words without the marks", () => {
    expect(plainText("**Two** leads:\n- [Thandi](/leads/lead_1) at `Kestrel`\n1. Call her")).toBe("Two leads:\nThandi at Kestrel\nCall her");
    expect(plainText("See [x](javascript:alert(1)).")).toBe("See x.");
  });

  it("reads out a reply full of unclosed links at once, not after seconds", () => {
    const started = performance.now();
    expect(plainText("[a](".repeat(2_000))).toHaveLength(8_000);
    expect(performance.now() - started).toBeLessThan(50);
  });

  it("keeps a paragraph's lines together and splits on a blank line", () => {
    expect(parseBlocks("one\ntwo\n\nthree\n### Next\n- a\n* b")).toEqual([
      { kind: "p", lines: ["one", "two"] },
      { kind: "p", lines: ["three"] },
      { kind: "heading", text: "Next" },
      { kind: "ul", items: ["a", "b"] },
    ]);
  });
});
