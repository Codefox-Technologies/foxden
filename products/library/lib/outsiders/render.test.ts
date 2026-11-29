import { describe, expect, it } from "vitest";
import { browserFamily } from "@/lib/shares/views";
import { deliveredDoc } from "./render";

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);

describe("a delivered doc", () => {
  const md = [
    "---\nclient: \"[[Apex Rigging]]\"\n---",
    "# Terms",
    `See [[Pricing|our pricing]], [the site](https://example.test) and https://auto.test. <b>kept</b>`,
    "Ask **[@Ada Lovelace](mailto:ada@colleague.test)** before you sign.",
    `![own](/api/pages/pge_x/images/${HASH}) ![later](/api/pages/pge_x/images/${OTHER}) ![](https://tracker.test/pixel.png)`,
  ].join("\n\n");
  const json = JSON.stringify(deliveredDoc(md, (h) => (h === HASH ? `/r/_s/tok/i/${h}` : null)));

  it("keeps a link's words and drops where it goes", () => {
    expect(json).toContain("our pricing");
    expect(json).toContain("the site");
    expect(json).toContain("https://auto.test");
    expect(json).not.toContain('"type":"link"');
    expect(json).not.toContain("pageLink");
    expect(json).not.toContain("example.test\"");
  });

  it("keeps a mention's @Name, never the person's address", () => {
    expect(json).toContain(`"marks":[{"type":"bold"}],"text":"@Ada Lovelace"`);
    expect(json).not.toContain("colleague.test");
    expect(json).not.toContain('"type":"mention"');
  });

  it("draws its own image at the share's path, and no other image at all", () => {
    expect(json).toContain(`"src":"/r/_s/tok/i/${HASH}"`);
    expect(json).not.toContain(OTHER);
    expect(json).not.toContain("tracker.test");
    expect(json).toContain("[later]");
    expect(json).toContain("[Image]");
  });

  it("is plain objects all the way down, which React hands a client component", () => {
    const doc = deliveredDoc("# Hi\n\n| a | b |\n|---|---|\n| 1 | 2 |", () => null) as { content: Array<{ attrs: object; content: Array<{ attrs: object }> }> };
    expect(Object.getPrototypeOf(doc.content[0]!.attrs)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(doc.content[1]!.attrs)).toBe(Object.prototype);
  });

  it("leaves the frontmatter out, and raw HTML as source", () => {
    expect(json).not.toContain("Apex Rigging");
    expect(json).toContain('"rawInline"');
  });
});

describe("a view's browser", () => {
  it("is its family, and whether it was a phone, never the whole user agent", () => {
    expect(browserFamily("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).toBe("Safari on a phone");
    expect(browserFamily("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0")).toBe("Edge");
    expect(browserFamily("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")).toBe("Chrome");
    expect(browserFamily("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0; rv:131.0) Gecko/20100101 Firefox/131.0")).toBe("Firefox");
    expect(browserFamily(null)).toBe("Another browser");
  });
});
