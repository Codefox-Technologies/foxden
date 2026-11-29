// @vitest-environment jsdom
import { DOMParser as PMDOMParser, DOMSerializer } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { docToMarkdown, markdownToDoc, schema } from "@/lib/doc/codec";
import { renderDiff } from "@/lib/history/render";
import { imageNodeView, isExternalImage, showWords } from "./external-images";

/** A doc's markdown drawn the way a reading view draws it (components/pages/PageBody.tsx). */
function read(markdown: string): HTMLElement {
  const host = document.createElement("div");
  host.append(DOMSerializer.fromSchema(schema).serializeFragment(markdownToDoc(markdown).content, { document }));
  document.body.replaceChildren(host);
  return host;
}

const OWN = "/api/pages/pge_0123456789abcdef/images/" + "a".repeat(64);
const TRACKER = "https://tracker.example/pixel.gif?reader=1";

describe("another site's image is not loaded until the reader asks", () => {
  it("knows Library's own images from another site's", () => {
    expect(isExternalImage(OWN)).toBe(false);
    expect(isExternalImage(`${location.origin}${OWN}`)).toBe(false);
    for (const src of [TRACKER, "http://x.example/a.png", "//cdn.example/a.png", "HTTPS://X.EXAMPLE/a.png"]) expect(isExternalImage(src), src).toBe(true);
    expect(isExternalImage("img/diagram.png")).toBe(false);
  });

  it("draws it as a placeholder with its alt text, and no image element, in a reading view", () => {
    const host = read(`See ![the chart](${TRACKER}) and ![ours](${OWN}).\n`);
    const imgs = [...host.querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([OWN]);
    const holder = host.querySelector(".lib-external-image")!;
    expect(holder.textContent).toBe("the chartShow image from tracker.example");
    expect(holder.querySelector("button")!.textContent).toBe(showWords(TRACKER));
  });

  it("loads that one image, with no referrer, when its button is pressed", () => {
    const host = read(`![a](${TRACKER})\n\n![b](https://other.example/b.png)\n`);
    host.querySelector<HTMLButtonElement>(".lib-external-image button")!.click();
    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toBe(TRACKER);
    expect(img.alt).toBe("a");
    expect(img.referrerPolicy).toBe("no-referrer");
    expect(host.querySelectorAll(".lib-external-image")).toHaveLength(1);
  });

  it("is a placeholder in a comparison too", () => {
    const host = document.createElement("div");
    host.append(renderDiff(markdownToDoc("Before.\n"), markdownToDoc(`Before.\n\n![x](${TRACKER})\n`), document));
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector(".lib-external-image")).not.toBeNull();
  });

  it("keeps the doc's markdown, and reads its own placeholder back as the image (a copy and paste)", () => {
    const md = `![the chart](${TRACKER} "Q3")\n`;
    expect(docToMarkdown(markdownToDoc(md))).toBe(md);
    const host = read(md);
    const back = PMDOMParser.fromSchema(schema).parse(host);
    let attrs: Record<string, unknown> | null = null;
    back.descendants((n) => {
      if (n.type.name === "image") attrs = n.attrs;
    });
    expect(attrs).toMatchObject({ src: TRACKER, alt: "the chart", title: "Q3" });
  });

  it("draws the same placeholder in the editor, whose button loads it in place", () => {
    const view = imageNodeView({ attrs: { src: TRACKER, alt: "the chart", title: null } }, {});
    document.body.replaceChildren(view.dom);
    expect(view.dom.querySelector("img")).toBeNull();
    view.dom.querySelector("button")!.click();
    expect(view.dom.querySelector("img")!.referrerPolicy).toBe("no-referrer");
    const own = imageNodeView({ attrs: { src: OWN, alt: null, title: null } }, { src: OWN });
    expect((own.dom as HTMLImageElement).getAttribute("src")).toBe(OWN);
  });
});
