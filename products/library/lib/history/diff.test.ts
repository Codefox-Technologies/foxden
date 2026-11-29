// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { markdownToDoc } from "@/lib/doc/codec";
import { renderDiff } from "./render";

/** The reading view as HTML, from two markdown texts. */
function render(before: string, after: string): HTMLElement {
  const host = document.createElement("div");
  host.append(renderDiff(markdownToDoc(before), markdownToDoc(after), document));
  return host;
}

describe("the comparison of two versions", () => {
  it("never parses a version's text as HTML", () => {
    const host = render("Safe.\n", 'Safe. <img src=x onerror="alert(1)"> <script>alert(2)</script>\n');
    expect(host.querySelector("img, script")).toBeNull();
    expect(host.textContent).toContain('<img src=x onerror="alert(1)">');
  });
});
