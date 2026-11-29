import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { renderSafeMarkdown } from "@/lib/markdown/render";

it("renders an injected script tag as visible text", () => {
  const markup = renderToStaticMarkup(renderSafeMarkdown('<script>alert("owned")</script>'));
  expect(markup).toContain("&lt;script&gt;");
  expect(markup).toContain("&lt;/script&gt;");
  expect(markup).not.toContain("<script>");
});

it("drops Markdown images entirely", () => {
  const markup = renderToStaticMarkup(renderSafeMarkdown("before ![tracking](https://attacker.example/pixel.png) after"));
  expect(markup).not.toContain("<img");
  expect(markup).not.toContain("tracking");
  expect(markup).not.toContain("attacker.example");
});

it("renders links as text and a bare URL, never as an anchor", () => {
  const markup = renderToStaticMarkup(renderSafeMarkdown("Read [the evidence](https://example.com/report)."));
  expect(markup).toContain("the evidence (https://example.com/report)");
  expect(markup).not.toContain("<a");
});

it("degrades Markdown tables and raw HTML blocks to plain text", () => {
  const markup = renderToStaticMarkup(renderSafeMarkdown("| A | B |\n| - | - |\n<div>raw</div>"));
  expect(markup).toContain("| A | B |");
  expect(markup).toContain("| - | - |");
  expect(markup).toContain("&lt;div&gt;raw&lt;/div&gt;");
  expect(markup).not.toContain("<table");
  expect(markup).not.toContain("<div>");
});
