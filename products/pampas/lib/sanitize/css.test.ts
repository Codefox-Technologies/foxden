import { describe, expect, it } from "vitest";
import { sanitizeCss, type CssSanitizeResult } from "./css";

const ALLOWED_ORIGINS = ["https://forms.example", "https://admin.example"];

function expectSingleStrip(result: CssSanitizeResult, reason: CssSanitizeResult["stripped"][number]["reason"]) {
  expect(result.stripped).toHaveLength(1);
  expect(result.stripped[0]).toEqual({ at: expect.stringMatching(/^\d+:\d+$/), reason });
}

describe("sanitizeCss unsafe constructs", () => {
  it("strips @import and preserves the remaining CSS", () => {
    const result = sanitizeCss('@import url("https://evil.example/theme.css");\n.card { color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("@import");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "import");
  });

  it("strips @namespace and preserves the remaining CSS", () => {
    const result = sanitizeCss('@namespace svg url("https://www.w3.org/2000/svg");\nsvg|a { color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("@namespace");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "namespace");
  });

  it("strips an @font-face with an off-origin src and preserves other rules", () => {
    const result = sanitizeCss('@font-face { font-family: Evil; src: url("https://evil.example/font.woff2"); }\n.card { color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("@font-face");
    expect(result.css).not.toContain("evil.example");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "font_face_offsite");
  });

  it("preserves an @font-face whose src URLs are same-origin or relative", () => {
    const result = sanitizeCss('@font-face { font-family: Hosted; src: url("https://forms.example/api/public/fonts/fnt_abc/400.woff2") format("woff2"), url("/api/public/fonts/fnt_abc/400.woff2") format("woff2"); }', ALLOWED_ORIGINS);

    expect(result.css).toContain("@font-face");
    expect(result.css).toContain("https://forms.example/api/public/fonts/fnt_abc/400.woff2");
    expect(result.css).toContain("/api/public/fonts/fnt_abc/400.woff2");
    expect(result.stripped).toEqual([]);
  });

  it("strips a multi-url @font-face when any src URL is off-origin", () => {
    const result = sanitizeCss('@font-face { font-family: Mixed; src: url("/api/public/fonts/fnt_abc/400.woff2") format("woff2"), url("https://evil.example/font.woff2") format("woff2"); }\n.card { color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("@font-face");
    expect(result.css).not.toContain("evil.example");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "font_face_offsite");
  });

  it("strips a declaration with an off-origin url() and preserves sibling declarations", () => {
    const result = sanitizeCss('.card { background: url("https://evil.example/image.png?next=https://forms.example"); color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("background");
    expect(result.css).not.toContain("evil.example");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "url_offsite");
  });

  it("strips a declaration with a data: url() and preserves sibling declarations", () => {
    const result = sanitizeCss('.card { background: url("data:image/svg+xml;base64,PHN2Zz4="); color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("background");
    expect(result.css).not.toContain("data:");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "url_data");
  });

  it("strips a declaration containing expression() and preserves sibling declarations", () => {
    const result = sanitizeCss(".card { width: expression(document.body.clientWidth); color: red; }", ALLOWED_ORIGINS);

    expect(result.css).not.toContain("expression");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "expression");
  });

  it("strips -moz-binding and preserves sibling declarations", () => {
    const result = sanitizeCss('.card { -moz-binding: url("/binding.xml#xss"); color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("-moz-binding");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "moz_binding");
  });

  it("strips behavior and preserves sibling declarations", () => {
    const result = sanitizeCss('.card { behavior: url("/unsafe.htc"); color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("behavior");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "behavior");
  });

  it("strips filter: progid and preserves sibling declarations", () => {
    const result = sanitizeCss('.card { filter: progid:DXImageTransform.Microsoft.Alpha(opacity=50); color: red; }', ALLOWED_ORIGINS);

    expect(result.css).not.toContain("progid");
    expect(result.css).toContain("color: red");
    expectSingleStrip(result, "progid");
  });
});

describe("sanitizeCss scoping", () => {
  it("prefixes a top-level selector with .pf-form", () => {
    expect(sanitizeCss(".card {}", ALLOWED_ORIGINS).css).toBe(".pf-form .card {}");
  });

  it("leaves an already-scoped selector untouched", () => {
    expect(sanitizeCss(".pf-form .x {}", ALLOWED_ORIGINS).css).toBe(".pf-form .x {}");
  });

  it("scopes selectors inside conditional at-rules", () => {
    expect(sanitizeCss("@media (min-width: 40rem) { .card {} }", ALLOWED_ORIGINS).css)
      .toBe("@media (min-width: 40rem) { .pf-form .card {} }");
  });

  it("does not scope keyframe selectors", () => {
    expect(sanitizeCss("@keyframes spin { from { opacity: 0; } 50% { opacity: .5; } to { opacity: 1; } }", ALLOWED_ORIGINS).css)
      .toBe("@keyframes spin { from { opacity: 0; } 50% { opacity: .5; } to { opacity: 1; } }");
  });
});

describe("sanitizeCss URLs and failure handling", () => {
  it("preserves same-origin and relative url() values", () => {
    const input = '.card { a: url("https://forms.example/a.png"); b: url(https://admin.example/b.png); c: url("/c.png"); d: url(../d.png); }';
    const result = sanitizeCss(input, ALLOWED_ORIGINS);

    expect(result.css).toContain('url("https://forms.example/a.png")');
    expect(result.css).toContain("url(https://admin.example/b.png)");
    expect(result.css).toContain('url("/c.png")');
    expect(result.css).toContain("url(../d.png)");
    expect(result.stripped).toEqual([]);
  });

  it("returns a total strip for malformed CSS", () => {
    const result = sanitizeCss(".card { color: red;", ALLOWED_ORIGINS);

    expect(result.css).toBe("");
    expect(result.stripped).toEqual([{ at: "input", reason: "parse_failed" }]);
  });

  it("retains a recognised prohibited reason when CSS containing it fails to parse", () => {
    expect(sanitizeCss('@import "https://evil.example/theme.css"; .card {', ALLOWED_ORIGINS)).toEqual({
      css: "",
      stripped: [{ at: "input", reason: "import" }],
    });
  });

  it("is idempotent", () => {
    const first = sanitizeCss('@import "https://evil.example/x.css"; @media (min-width: 1px) { .card { background: url(/safe.png); color: red; } }', ALLOWED_ORIGINS);
    const second = sanitizeCss(first.css, ALLOWED_ORIGINS);

    expect(second.css).toBe(first.css);
    expect(second.stripped).toEqual([]);
  });
});
