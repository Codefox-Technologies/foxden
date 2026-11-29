import { describe, expect, it } from "vitest";
import { assertClean, renderFrame, type ServedAsset } from "./inline";
import { analyseArtifact, visibleText } from "./parse";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const asset = (path: string, hash: string, contentType: string, size: number, category: ServedAsset["category"]): [string, ServedAsset] => [path, { path, hash, contentType, size, category }];
const assets = new Map<string, ServedAsset>([
  asset("img/small.png", "a".repeat(64), "image/png", PNG.length, "image"),
  asset("img/large.png", "b".repeat(64), "image/png", 900_000, "image"),
  asset("media/intro.mp4", "c".repeat(64), "video/mp4", 5_000_000, "video"),
  asset("fonts/house.woff2", "d".repeat(64), "font/woff2", 4, "font"),
  asset("css/site.css", "e".repeat(64), "text/css", 10, "style"),
  asset("css/more.css", "f".repeat(64), "text/css", 10, "style"),
  asset("js/app.js", "1".repeat(64), "text/javascript", 10, "script"),
]);
const bytes: Record<string, Buffer> = {
  ["a".repeat(64)]: PNG,
  ["d".repeat(64)]: Buffer.from("wOF2"),
  ["e".repeat(64)]: Buffer.from('@import "more.css";\n@font-face { font-family: House; src: url(../fonts/house.woff2) format("woff2"); }\n.hero { background: url("../img/small.png"), url(https://cdn.example.com/x.png); }'),
  ["f".repeat(64)]: Buffer.from(".more { background-image: url(../img/large.png); }"),
  ["1".repeat(64)]: Buffer.from('window.loaded = "</script><b>"; // <!-- not a comment'),
};

const SOURCE = `<!doctype html><html><head>
<meta charset="utf-8"><meta http-equiv="refresh" content="0;url=https://evil.example/">
<base href="https://evil.example/">
<link rel="preconnect" href="https://evil.example"><link rel="dns-prefetch" href="//evil.example"><link rel="prefetch" href="https://evil.example/p">
<link rel="stylesheet" href="css/site.css"><link rel="stylesheet" href="https://cdn.example.com/style.css">
<script src="js/app.js"></script><script src="https://cdn.example.com/lib.js"></script>
<style>body { background: url(img/small.png) } @import url("https://evil.example/x.css");</style>
<title>Apex, the plan</title></head>
<body>
<section data-sec="intro" aria-labelledby="h-intro"><h2 id="h-intro">Hello <span data-reader-field="first_name">there</span></h2>
<img src="img/small.png" srcset="img/small.png 1x, img/large.png 2x, https://evil.example/3.png 3x">
<img src="https://evil.example/pixel.gif"><img src="img/missing.png">
<video src="media/intro.mp4" poster="img/large.png"></video>
<iframe src="https://evil.example/frame"></iframe><object data="https://evil.example/o"></object><embed src="https://evil.example/e">
<form action="https://evil.example/f"><button formaction="https://evil.example/g">Go</button></form>
<a href="https://northwind.example/" ping="https://evil.example/ping">Our site</a> <a href="#next">Next</a>
<div style="background: url(https://evil.example/bg.png)">x</div>
<svg><image href="img/small.png"/><use href="#icon"/></svg>
</section>
<section data-section="next"><h2>Next steps</h2><p>Sign the NDA.</p></section>
<script>window.inline = 1</script>
</body></html>`;

const render = (over: Partial<Parameters<typeof renderFrame>[0]> = {}) =>
  renderFrame({
    html: SOURCE,
    assets,
    read: async (hash) => bytes[hash] ?? Buffer.alloc(0),
    mediaUrl: (hash) => `/_m/TOKEN/${hash}`,
    inlineMaxBytes: 256 * 1024,
    mode: "scripts",
    runtime: "/*runtime*/window.__library = 1;",
    ...over,
  });

describe("serving an artifact (design §10)", () => {
  it("puts the runtime first, before a line of the artifact runs", async () => {
    const out = await render();
    expect(out.indexOf("/*runtime*/")).toBeGreaterThan(0);
    expect(out.indexOf("/*runtime*/")).toBeLessThan(out.indexOf("<meta charset"));
    expect(out.indexOf("<script>")).toBe(out.lastIndexOf("/*runtime*/") - "<script>".length);
  });

  it("takes out everything that loads or navigates on its own", async () => {
    const out = await render();
    expect(out).not.toMatch(/<base|http-equiv|<link|<iframe|<object|<embed|ping=|action=|formaction=/i);
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("cdn.example.com");
    expect(() => assertClean(out, true)).not.toThrow();
  });

  it("writes in its own small files and streams the large ones by hash", async () => {
    const out = await render();
    const png = `data:image/png;base64,${PNG.toString("base64")}`;
    expect(out).toContain(`src="${png}"`);
    expect(out).toContain(`srcset="${png} 1x, /_m/TOKEN/${"b".repeat(64)} 2x"`);
    expect(out).toContain(`src="/_m/TOKEN/${"c".repeat(64)}"`);
    expect(out).toContain(`poster="/_m/TOKEN/${"b".repeat(64)}"`);
    expect(out).toContain(`url("data:font/woff2;base64,${Buffer.from("wOF2").toString("base64")}")`);
    expect(out).toContain(`.more { background-image: url("/_m/TOKEN/${"b".repeat(64)}"); }`);
    expect(out).toContain("background: url(\"" + png + "\"), none;");
    expect(out).toContain(`<image href="${png}"></image>`);
    expect(out).toContain('<use href="#icon"></use>');
    // Its script, written in, with nothing in it able to close the element early.
    expect(out).toContain('window.loaded = "<\\/script><b>"; // <\\!-- not a comment');
    expect(out).toContain("<script>window.inline = 1</script>");
    // The missing image keeps no src at all.
    expect(out).toMatch(/<img>/);
  });

  it("keeps hyperlinks for the runtime to ask about, and drops them with scripts off", async () => {
    expect(await render()).toContain('<a href="https://northwind.example/">Our site</a>');
    const off = await render({ mode: "static", runtime: null });
    expect(off).not.toContain("<script");
    expect(off).not.toContain("northwind.example");
    expect(off).toContain('<a href="#next">Next</a>');
    expect(off).toContain("<a>Our site</a>");
  });

  it("serves every reader the same page, and leaves the stored source as it was", async () => {
    const stored = SOURCE.slice();
    const ada = await render({ mediaUrl: (h) => `/_m/ADA/${h}` });
    const ben = await render({ mediaUrl: (h) => `/_m/BEN/${h}` });
    expect(SOURCE).toBe(stored);
    expect(ada.replaceAll("/_m/ADA/", "/_m/X/")).toBe(ben.replaceAll("/_m/BEN/", "/_m/X/"));
    // Reader fields are filled in the browser, never here.
    expect(ada).toContain('<span data-reader-field="first_name">there</span>');
  });

  it("gives every script it serves the answer's nonce, and refuses a page holding one without it", async () => {
    const html = `<!doctype html><html><head><script src="js/app.js"></script></head><body>
<script nonce="the-author's">window.inline = 1</script><script type="module">window.mod = 1</script>
<svg><script>window.svg = 1</script></svg>
<template><p>later</p><script>window.late = 1</script></template></body></html>`;
    const out = await render({ html, nonce: "N0nce" });
    const scripts = out.match(/<script[^>]*>/g) ?? [];
    // The runtime, the file written in, the inline one, the module, the SVG's, and the one in a template for later.
    expect(scripts).toHaveLength(6);
    for (const tag of scripts) expect(tag).toMatch(/ nonce="N0nce"/);
    expect(out).not.toContain("the-author's");
    expect(() => assertClean(out, true, "N0nce")).not.toThrow();
    expect(() => assertClean(out.replace(' nonce="N0nce"', ""), true, "N0nce")).toThrow(/script without the answer's nonce/);
    expect(() => assertClean(out, true, "another")).toThrow(/script without the answer's nonce/);
    // With no nonce asked for (a page rendered for print), scripts are served as they were.
    expect(await render({ html })).not.toContain("N0nce");
    // With scripts off there is no script to give one to.
    expect(await render({ html, mode: "static", runtime: null, nonce: "N0nce" })).not.toMatch(/<script|N0nce/);
  });

  it("refuses a page whose markup brings back what was taken out", () => {
    // Text a parser kept as text, which reads as a refresh once it is markup again.
    expect(() => assertClean('<svg><style><meta http-equiv="refresh" content="0;url=https://evil.example/"></style></svg>', true)).toThrow(/meta/);
  });

  it("keeps an SVG style's text as text, so nothing in it becomes markup", async () => {
    const out = await renderFrame({
      html: "<svg><style>a { fill: red } &lt;meta http-equiv=refresh content=0;url=https://evil.example/&gt;</style></svg>",
      assets: new Map(),
      read: async () => Buffer.alloc(0),
      mediaUrl: (h) => h,
      inlineMaxBytes: 0,
      mode: "scripts",
      runtime: null,
    });
    expect(out).toContain("&lt;meta");
    expect(() => assertClean(out, true)).not.toThrow();
  });
});

describe("what a save reads from an artifact", () => {
  it("its sections, reader fields, the files it uses and what will be dropped", () => {
    const css = (p: string) => (bytes[assets.get(p)?.hash ?? ""] ?? Buffer.alloc(0)).toString("utf8");
    const a = analyseArtifact(SOURCE, new Set(assets.keys()), css);
    expect(a.sections).toEqual([
      { id: "intro", title: "Hello there" },
      { id: "next", title: "Next steps" },
    ]);
    expect(a.readerFields).toEqual(["first_name"]);
    expect([...a.used].sort()).toEqual(["css/more.css", "css/site.css", "fonts/house.woff2", "img/large.png", "img/small.png", "js/app.js", "media/intro.mp4"]);
    expect(a.dropped.map((d) => `${d.why} ${d.ref}`)).toEqual(
      expect.arrayContaining([
        "other-origin https://evil.example",
        "other-origin https://cdn.example.com/style.css",
        "other-origin https://cdn.example.com/lib.js",
        "other-origin https://evil.example/pixel.gif",
        "missing img/missing.png",
        "other-origin https://cdn.example.com/x.png",
      ]),
    );
  });

  it("its text for search, with no scripts or styles in it", () => {
    const text = visibleText(SOURCE);
    expect(text).toContain("Apex, the plan");
    expect(text).toContain("Sign the NDA.");
    expect(text).not.toContain("window.inline");
    expect(text).not.toContain("background");
  });
});
