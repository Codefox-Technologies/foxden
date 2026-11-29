import { Transform } from "@tiptap/pm/transform";
import { describe, expect, it } from "vitest";
import { docToMarkdown, markdownToDoc, markdownToYDoc, yDocToMarkdown } from "../../doc/codec";

// Every block and mark the editor offers, alone and nested, in the canonical form the codec writes
// for a doc made in the editor. Each must come back byte for byte, and as the same doc.
const CASES: Record<string, string> = {
  paragraph: "A paragraph of text.\n",
  "two paragraphs": "One.\n\nTwo.\n",
  "headings 1 to 6": "# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n",
  "bullet list": "- one\n- two\n- three\n",
  "ordered list": "1. one\n2. two\n3. three\n",
  "ordered list from 7": "7. seven\n8. eight\n",
  "loose list": "- one\n\n- two\n",
  "task list": "- [ ] to do\n- [x] done\n",
  "task list three deep": "- [ ] one\n  - [ ] two\n    - [x] three\n      - [ ] four\n",
  "mixed list": "- [ ] a task\n- a bullet\n  1. ordered\n     - [x] task in an ordered list's bullet\n",
  "tasks in an ordered list": "1. [ ] first\n2. [x] second\n",
  blockquote: "> A quote.\n",
  "quote of two paragraphs": "> One.\n>\n> Two.\n",
  "callout note": "> [!note]\n> Useful.\n",
  "callout tip": "> [!tip]\n> Helpful.\n",
  "callout important": "> [!important]\n> Crucial.\n",
  "callout warning": "> [!warning]\n> Careful.\n",
  "callout caution": "> [!caution]\n> Dangerous.\n",
  "code with a language": "```ts\nconst a = 1;\n\nconsole.log(a);\n```\n",
  "code without one": "```\nplain\n```\n",
  "code holding a fence": "````md\n```js\nx\n```\n````\n",
  "empty code": "```\n```\n",
  rule: "Above.\n\n---\n\nBelow.\n",
  table: "| Name | Count | Note |\n| :--- | ---: | :---: |\n| a | 1 | x |\n| b | 2 | y |\n",
  "table with every mark": "| Mark | Cell |\n| --- | --- |\n| **bold** *italic* | ~~strike~~ `code` |\n| [link](https://example.com) | [[Page]] and [[Page\\|shown]] |\n| `a\\|b` | a \\| b |\n",
  "empty cells": "| a | b |\n| --- | --- |\n|  | x |\n",
  image: "![A fox](https://example.com/fox.png \"The fox\")\n",
  "image in text": "Before ![icon](https://example.com/i.png) after.\n",
  "image with a width": "![A fox](https://example.com/fox.png){width=small}\n",
  "image with a title and a width": "![A fox](https://example.com/fox.png \"The fox\"){width=full}\n",
  "sized images in text and in a table": "Before ![icon](https://example.com/i.png){width=medium} after.\n\n| Chart |\n| --- |\n| ![c](https://example.com/c.png){width=small} |\n",
  "hard break": "Line one\\\nline two\n",
  marks: "**bold** *italic* ~~strike~~ `code` [link](https://example.com \"Title\")\n",
  "nested marks": "**bold *and italic* and [a **link**](https://example.com)**\n",
  "code inside marks": "**`bold code`** and [`linked code`](https://example.com)\n",
  "code holding backticks": "`` a`b `` and ` `` `\n",
  "bare link": "See https://example.com/path for more.\n",
  email: "Write to someone@example.com today.\n",
  "page links": "[[Page]], [[Page|shown]], [[Page#Heading]] and [[space-slug:Page]].\n",
  frontmatter: "---\ntitle: Pricing\nsupersedes: [[Price book 2026-09]]\n---\n\n# Pricing\n",
  "html block": "<div class=\"box\">\n<b>raw</b>\n</div>\n\nAfter.\n",
  "html comment": "<!-- a comment -->\n",
  "inline html": "Press <kbd>Cmd</kbd> and <span style=\"color: red\">this</span>.\n",
  "escaped punctuation": "Not \\*emphasis\\*, not \\[a link\\](x), not \\`code\\`, a \\<tag> and \\# here.\n",
  "line-start escapes": "\\# not a heading\n\n\\- not a list\n\n1\\. not a list\n\n\\> not a quote\n",
  "list in a quote": "> - one\n>   - two\n> - three\n",
  "quote in a list": "- item\n  > quoted\n",
  "callout holding a list": "> [!tip]\n> - one\n> - two\n",
  "callout holding code": "> [!warning]\n> ```sh\n> rm -rf /\n> ```\n",
  "callout of several blocks": "> [!note]\n> Text.\n>\n> | a |\n> | --- |\n> | b |\n",
  "code in a list": "- item\n  ```js\n  x();\n  ```\n- next\n",
  "table in a list": "- item\n\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n",
  "heading in a quote": "> # Title\n>\n> Body.\n",
  "ordered list holding paragraphs": "1. First.\n\n   More of the first.\n\n2. Second.\n",
  "nested ordered": "1. one\n   1. one.one\n   2. one.two\n2. two\n",
  "deep nesting": "- a\n  - b\n    - c\n      > quote\n      >\n      > ```\n      > code\n      > ```\n",
  mention: "Ask [@Ada Lovelace](mailto:ada@example.com) to check.\n",
  "mention in a table": "| Owner | Task |\n| --- | --- |\n| [@Ada](mailto:ada@example.com) | Venue |\n",
  "mentions in a heading, a to-do and a quote": "# For [@Ada](mailto:ada@example.com)\n\n- [ ] [@Bea](mailto:bea@example.com) books it\n  - [@Cal](mailto:cal@example.com) checks\n\n> [!note]\n> Agreed with [@Dee](mailto:dee@example.com).\n",
  "mention beside a link and a page link": "[@Ada](mailto:ada@example.com) [the brief](https://example.com) [[Pricing]]\n",
};

describe("markdown round trip, every block and mark", () => {
  for (const [name, md] of Object.entries(CASES)) {
    it(name, () => {
      const doc = markdownToDoc(md);
      expect(docToMarkdown(doc)).toBe(md);
      expect(markdownToDoc(docToMarkdown(doc)).eq(doc)).toBe(true);
      expect(yDocToMarkdown(markdownToYDoc(md))).toBe(md);
    });
  }

  it("parses each case into the nodes it names", () => {
    const types = (md: string) => {
      const seen = new Set<string>();
      markdownToDoc(md).descendants((n) => { seen.add(n.type.name); n.marks.forEach((m) => seen.add(m.type.name)); });
      return seen;
    };
    expect(types(CASES["callout warning"]!)).toContain("callout");
    expect(types(CASES["task list three deep"]!)).toContain("taskItem");
    expect([...types(CASES["table with every mark"]!)]).toEqual(expect.arrayContaining(["table", "tableHeader", "tableCell", "bold", "italic", "strike", "code", "link", "pageLink"]));
    expect([...types(CASES.frontmatter!)]).toEqual(expect.arrayContaining(["frontmatter", "heading"]));
    expect([...types(CASES["html block"]!)]).toContain("rawBlock");
    expect([...types(CASES["inline html"]!)]).toContain("rawInline");
    expect([...types(CASES["hard break"]!)]).toContain("hardBreak");
    expect([...types(CASES["bare link"]!)]).toContain("link");
    expect([...types(CASES.mention!)]).toContain("mention");
    expect([...types(CASES.mention!)]).not.toContain("link");
    expect([...types(CASES["mention in a table"]!)]).toEqual(expect.arrayContaining(["tableCell", "mention"]));
    const callout = markdownToDoc(CASES["callout important"]!).firstChild!;
    expect(callout.attrs.kind).toBe("important");
    const cells = markdownToDoc(CASES.table!).firstChild!.firstChild!;
    expect([cells.child(0).attrs.align, cells.child(1).attrs.align, cells.child(2).attrs.align]).toEqual(["left", "right", "center"]);
    const link = markdownToDoc("[[space-slug:Page#Heading|shown]]\n").firstChild!.firstChild!;
    expect(link.attrs).toEqual({ target: "space-slug:Page#Heading", label: "shown" });
  });
});

describe("source style survives an unchanged save", () => {
  const STYLED: Record<string, string> = {
    "star and plus bullets": "* one\n* two\n\n+ three\n",
    "paren ordered list, all ones": "1) one\n1) two\n1) three\n",
    "wide marker padding": "-   one\n-   two\n",
    "setext headings": "Title\n=====\n\nSection\n-------\n",
    "tilde and long fences": "~~~ts\nx\n~~~\n\n`````\ny\n`````\n",
    "indented code": "    indented\n    code\n",
    "starred rule": "***\n",
    "underscore emphasis": "__strong__ and _em_\n",
    "padded table": "| Name   | Count |\n|--------|------:|\n| a      |     1 |\n",
    "extra blank lines": "One.\n\n\n\nTwo.\n",
    "no final newline": "Ends here.",
    "two final newlines": "Ends here.\n\n",
    "wrapped paragraph": "A paragraph that the author\nwrapped at a narrow width\nby hand.\n",
    "lazy continuation": "- an item whose text\ncontinues without indentation\n",
    "lazy quote": "> a quote whose text\ncontinues without a marker\n",
    "trailing-space hard break": "one  \ntwo\n",
    "uppercase alert": "> [!NOTE]\n> Shouted.\n",
    "entities": "Fish &amp; chips &mdash; and &#35;1.\n",
    "autolink": "<https://example.com>\n",
    "indented list": "  - indented\n  - list\n",
    "link definition": "[a][ref]\n\n[ref]: https://example.com\n",
  };
  for (const [name, md] of Object.entries(STYLED)) {
    it(name, () => {
      expect(docToMarkdown(markdownToDoc(md))).toBe(md);
      expect(yDocToMarkdown(markdownToYDoc(md))).toBe(md);
    });
  }

  it("writes an edited block canonically, and only that block", () => {
    const doc = markdownToDoc("* one\n* two\n\n__strong__ text\n");
    const edited = new Transform(doc).insert(doc.content.size - 1, doc.type.schema.text(" more")).doc;
    expect(docToMarkdown(edited)).toBe("* one\n* two\n\n**strong** text more\n");
  });
});
