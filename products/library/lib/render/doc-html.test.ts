import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDocument, walk, attr } from "@/lib/artifacts/parse";
import { artifactHtml, docHtml, docPage, DOC_CSP, type DocPrintInput } from "./doc-html";

/**
 * A doc as the renderer prints it (design §10, §16.8): the same version prints the same bytes, and the
 * page names nothing a browser would fetch. Every element a browser could load from is looked for in the
 * parsed output, not in a regex over it.
 */
const OWN = `/api/pages/pge_doc/images/${"a".repeat(64)}`;
const GONE = `/api/pages/pge_doc/images/${"b".repeat(64)}`;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const MARKDOWN = `---
type: proposal
---
# Terms

A paragraph with **bold**, _italic_, ~~struck~~, \`code\`, [a link](https://example.com/terms), [a mail](mailto:ada@example.com),
[a path](/p/pge_other), [a script](javascript:alert(1)), [a transfer](ftp://files.example/x) and [[Pricing|the pricing page]].

> [!warning]
> Read this first.

> A quote.

- one
- [x] done
- [ ] to do

1. first
2. second

| Item | Price |
| --- | --- |
| Discovery | £4,000 |

\`\`\`ts
const x = "<script>alert(1)</script>";
\`\`\`

<script>alert("raw")</script>
<img src="https://tracker.example/raw.gif">

---

![Our chart](${OWN})
![A lost chart](${GONE})
![Their pixel](https://tracker.example/p.gif?reader=ada)
![Protocol relative](//cdn.example/x.png)
![Written in](${PNG})
`;

const input = (over: Partial<DocPrintInput> = {}): DocPrintInput => ({
  title: "Apex <terms> & conditions",
  markdown: MARKDOWN,
  savedAt: new Date("2026-11-24T23:30:00Z"),
  brand: { name: "Acme & Co", accent: "#123abc", logo: PNG, paper: "A4" },
  images: new Map([[OWN, PNG]]),
  origin: "https://library.example.test/",
  ...over,
});

/** Everything in the printed page that a browser would fetch or run on its own. */
function loaders(html: string): string[] {
  const found: string[] = [];
  walk(parseDocument(html, true), (el) => {
    if (["script", "iframe", "frame", "object", "embed", "link", "base", "video", "audio", "source"].includes(el.tagName)) found.push(`<${el.tagName}>`);
    for (const name of ["src", "srcset", "poster", "background", "data"]) {
      const v = attr(el, name);
      if (v !== null && !v.startsWith("data:")) found.push(`${el.tagName}[${name}=${v}]`);
    }
    const style = attr(el, "style");
    if (style && /url\(/i.test(style)) found.push(`${el.tagName}[style=${style}]`);
    for (const a of el.attrs) if (/^on/i.test(a.name)) found.push(`${el.tagName}[${a.name}]`);
  });
  return found;
}

afterEach(() => vi.unstubAllGlobals());

describe("a doc's print HTML", () => {
  it("is the same bytes for the same version, whatever order its images were read in", () => {
    const a = docHtml(input());
    const b = docHtml(input({ images: new Map([[GONE, "data:image/png;base64,AAAA"], [OWN, PNG]]).set(GONE, "data:image/png;base64,AAAA") }));
    const c = docHtml(input({ images: new Map([[OWN, PNG], [GONE, "data:image/png;base64,AAAA"]]) }));
    expect(docHtml(input())).toBe(a);
    expect(b).toBe(c);
    expect(docPage({ title: "T", brand: input().brand })).toEqual(docPage({ title: "T", brand: input().brand }));
  });

  it("fetches nothing and names nothing a browser would fetch: another site's image is a placeholder", () => {
    const fetched = vi.fn(() => Promise.reject(new Error("no fetch")));
    vi.stubGlobal("fetch", fetched);
    const html = docHtml(input());
    expect(fetched).not.toHaveBeenCalled();
    expect(loaders(html)).toEqual([]);
    expect(html).not.toContain("tracker.example/p.gif");
    expect(html).not.toContain("cdn.example/x.png");
    expect(html).toContain("Image from tracker.example, not included: Their pixel");
    expect(html).toContain("Image from cdn.example, not included: Protocol relative");
    // Library's own image is written in; one the reader could not open is not, and says so.
    expect(html).toContain(`<img src="${PNG}" alt="Our chart">`);
    expect(html).toContain("An image that could not be included: A lost chart");
    expect(html).not.toContain(GONE);
    expect(html).toContain(`content="${DOC_CSP}"`);
  });

  it("never parses the version as HTML: raw HTML and code print as text", () => {
    const html = docHtml(input());
    expect(html).toContain("&lt;script&gt;alert(&quot;raw&quot;)&lt;/script&gt;".replace(/&quot;/g, '"'));
    expect(html).toContain("const x = &quot;&lt;script&gt;".replace(/&quot;/g, '"'));
    expect(html).toContain("Apex &lt;terms&gt; &amp; conditions");
    expect(html).toContain("Acme &amp; Co");
  });

  it("keeps web and mail links, makes Library's paths whole, and drops any other address", () => {
    const html = docHtml(input());
    expect(html).toContain('<a href="https://example.com/terms">a link</a>');
    expect(html).toContain('<a href="mailto:ada@example.com">a mail</a>');
    expect(html).toContain('<a href="https://library.example.test/p/pge_other">a path</a>');
    // markdown-it never makes a javascript: link (it stays words); an ftp: one it makes, and the print drops its address.
    expect(html).not.toMatch(/href="(javascript|ftp):/);
    expect(html).toContain(", a transfer and ");
    expect(html).toContain("the pricing page");
  });

  it("prints every block the reading view draws, and leaves the properties out", () => {
    const html = docHtml(input());
    for (const want of ['<h2 data-level="1">Terms</h2>', "<strong>bold</strong>", "<em>italic</em>", "<s>struck</s>", "<code>code</code>", 'data-callout="warning"', "<blockquote>", '<li data-checked="true" data-type="taskItem">', '<li data-checked="false" data-type="taskItem">', "<ol>", "<table", "<th", "£4,000", "<hr>"]) {
      expect(html, want).toContain(want);
    }
    expect(html).not.toContain("proposal");
    expect(html).toContain("Saved 24 November 2026");
    expect(html).not.toMatch(/Version \d/);
  });

  it("wears the organisation's brand, or Library's own look without one", () => {
    expect(docHtml(input())).toContain("--fx-accent: #123abc");
    const plain = docHtml(input({ brand: { name: "Acme", accent: null, logo: null, paper: "Letter" } }));
    expect(plain).not.toContain(`class="lib-print-logo"`);
    expect(plain).not.toMatch(/--fx-accent: #/);
    expect(docPage({ title: "T", brand: { name: "Acme", accent: null, logo: null, paper: "Letter" } }).size).toBe("Letter");
    const footer = docPage({ title: "Apex <terms>", brand: input().brand }).footer!;
    expect(footer).toContain("Apex &lt;terms&gt;</span>");
    expect(footer).not.toContain("version");
    expect(footer).toContain('class="pageNumber"');
  });
});

describe("an artifact's print HTML", () => {
  it("writes every asset in, streams nothing, and puts the policy first", async () => {
    const big = Buffer.alloc(400 * 1024, 1);
    const html = await artifactHtml({
      html: `<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><img src="big.png"><img src="https://other.example/x.png"><video src="clip.mp4"></video><span data-reader-field="first_name"></span><script>document.body.dataset.ran = "1"</script></body></html>`,
      assets: [
        { path: "style.css", hash: "c".repeat(64), contentType: "text/css", size: 12, category: "style" },
        { path: "big.png", hash: "d".repeat(64), contentType: "image/png", size: big.length, category: "image" },
        { path: "clip.mp4", hash: "e".repeat(64), contentType: "video/mp4", size: 10, category: "video" },
      ],
      read: async (hash) => (hash.startsWith("c") ? Buffer.from("body{color:red}") : big),
      scripts: true,
    });
    expect(html.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(html.indexOf("<style"));
    expect(html).toContain("data:image/png;base64,");
    expect(html).not.toContain("other.example");
    expect(html).toContain('src="data:,"');
    expect(html).toContain('data-reader-field="first_name"></span>');
    expect(html).toContain('document.body.dataset.ran = "1"');
    const off = await artifactHtml({ html: "<html><body><script>x()</script><p>hi</p></body></html>", assets: [], read: async () => Buffer.alloc(0), scripts: false });
    expect(off).not.toContain("<script>x()");
  });
});
