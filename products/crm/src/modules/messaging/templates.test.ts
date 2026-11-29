import { describe, expect, it } from "vitest";
import { sanitizeTemplateHtml } from "./templates";

/**
 * The template body is editable via all-user surfaces (Settings UI + the
 * create/update_template MCP tools) and later injected into a live
 * contentEditable — so it MUST be sanitized on write. This locks that in.
 */
describe("sanitizeTemplateHtml", () => {
  it("keeps the editor's formatting + {{variables}}", () => {
    const out = sanitizeTemplateHtml(
      '<p>Hi <strong>{{firstName}}</strong>,</p><ul><li>one</li></ul>' +
        '<a href="https://codefox.ai">link</a>',
    );
    expect(out).toContain("<strong>");
    expect(out).toContain("{{firstName}}");
    expect(out).toContain("<li>one</li>");
    expect(out).toContain('href="https://codefox.ai"');
  });

  it("strips the stored-XSS vectors (script, event handlers, bad schemes)", () => {
    expect(sanitizeTemplateHtml('<img src=x onerror="alert(1)">')).not.toContain("onerror");
    expect(sanitizeTemplateHtml('<img src=x onerror="alert(1)">')).not.toContain("<img");
    expect(sanitizeTemplateHtml("<script>alert(1)</script>hi")).not.toContain("<script");
    expect(sanitizeTemplateHtml("<script>alert(1)</script>hi")).toContain("hi");
    expect(sanitizeTemplateHtml('<a href="javascript:alert(1)">x</a>')).not.toContain("javascript:");
    expect(sanitizeTemplateHtml('<p onclick="steal()">t</p>')).not.toContain("onclick");
  });
});
