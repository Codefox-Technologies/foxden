import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown, suiteAddress } from "../react/palette-markdown.ts";

/** The assistant's answers carry other people's words: no markup of theirs may become a link out, an image or HTML. */

const CRM = "https://crm.example.com";
const origins = new Map([[CRM, "fennec"]]);
const DEAL = `${CRM}/deals/dl_0123456789abcdef`;
const links = (source) => {
  const found = [];
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      if (value.type === "link") found.push(value.href);
      Object.values(value).forEach(walk);
    }
  };
  walk(parseMarkdown(source, origins));
  return found;
};

test("a link goes only to a page or a record of this suite, and carries nothing else", () => {
  assert.deepEqual(links(`[Acme](${DEAL}?note=secret&to=evil#secret) and ${DEAL}.`), [DEAL, DEAL]);
  for (const hostile of [
    "[x](https://evil.example/?q=secret)",
    "https://evil.example/secret",
    "[x](javascript:alert(1))",
    "[x](data:text/html,hi)",
    "[x](//evil.example)",
    `[x](${CRM}.evil.example/deals/dl_0123456789abcdef)`,
    "[x](https://crm.example.com@evil.example/deals/dl_0123456789abcdef)",
    "[x](https://user:pass@crm.example.com/deals/dl_0123456789abcdef)",
    `[x](${CRM}/api/export?all=1)`,
    `[x](${CRM}/f/a-public-token-1)`,
    "[![x](https://evil.example/p.png)](https://evil.example)",
    "<https://evil.example>",
  ])
    assert.deepEqual(links(hostile), [], hostile);
});

test("an address that is not the suite's is still said, as text", () => {
  assert.deepEqual(parseMarkdown("[Sign in](https://evil.example/login)", origins), [{ type: "p", children: [{ type: "text", text: "Sign in (https://evil.example/login)" }] }]);
});

test("an image is its words and HTML is text", () => {
  assert.deepEqual(parseMarkdown("![a chart](https://evil.example/?q=secret)", origins), [{ type: "p", children: [{ type: "text", text: "a chart" }] }]);
  assert.deepEqual(parseMarkdown("<img src=x onerror=alert(1)>", origins), [{ type: "p", children: [{ type: "text", text: "<img src=x onerror=alert(1)>" }] }]);
});

test("nothing in an address turns it around", () => {
  assert.equal(suiteAddress(`${CRM}/\u202e/deals/x_1`, origins), null);
  assert.equal(links(`**[Acme\u202e](${DEAL})**`).length, 1);
});
