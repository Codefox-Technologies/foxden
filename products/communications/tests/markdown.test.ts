import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, rendersMarkdown } from "@/components/Markdown";

/* Markdown in a message body.
 *
 * The agent writes its drafts as markdown — lists of steps, a bold warning, a link to a knowledge
 * source — and before this the staff inbox printed the source text: an operator read `**like
 * this**` and `- like this`. Only the visitor's view of a team reply was ever rendered.
 *
 * This renders for real rather than reading the source. There is no jsdom here
 * (`environment: "node"`), but `renderToStaticMarkup` needs none, and a markdown renderer is
 * exactly the thing to test by its output: whether `<strong>` came out, and — the half that
 * matters more — whether anything came out that should not have. */

const html = (body: string) => renderToStaticMarkup(createElement(Markdown, { body }));

describe("which bodies are markdown", () => {
  it("renders an authored body and leaves a visitor's own words alone", () => {
    expect(rendersMarkdown("outgoing")).toBe(true);
    // Staff write notes with lists in them too.
    expect(rendersMarkdown("note")).toBe(true);
    // The one a stranger controls, and the one not written as markdown.
    expect(rendersMarkdown("incoming")).toBe(false);
  });
});

describe("what the renderer produces", () => {
  it("makes a link leave the app without carrying a referrer", () => {
    const out = html("[docs](https://example.com/guide)");
    expect(out).toContain('href="https://example.com/guide"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain("noopener");
    expect(out).toContain("noreferrer");
  });

  /* The half that matters more. These bodies reach the renderer from a staff member, an agent, or
     a quoted address — so what must hold is that none of it can become live markup. */
  it("renders no raw HTML and no script-bearing URL", () => {
    const script = html("<script>alert(1)</script>");
    expect(script).not.toContain("<script>");
    expect(script).toContain("&lt;script&gt;");

    // An <img onerror> is the usual way this is tried. It stays text: the tag is escaped, so the
    // `onerror=` that survives in the output is characters on the page, not an attribute on an
    // element. Asserting the escaping rather than the absence of the substring is the real property.
    const img = html('<img src="x" onerror="alert(1)">');
    expect(img).not.toContain("<img");
    expect(img).toContain("&lt;img");

    // `defaultUrlTransform` drops a protocol outside the allowlist, so the anchor loses its target.
    const js = html("[click](javascript:alert(1))");
    expect(js).not.toContain("javascript:");

    // An inline <a> written as HTML is text, not a second kind of link.
    expect(html('<a href="https://evil.test">x</a>')).not.toContain('href="https://evil.test"');
  });
});
