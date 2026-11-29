import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyMarkdownToYDoc, yDocToMarkdown } from "@/lib/doc/codec";
import { blocksOf } from "./merge";
import { purgeFromYDoc, PURGED } from "./purge";

const S = "ghp_Z8m3Qx7Lp2Rk9Vt4Wn6Bj1Ch5Df0Gs3Ea8Yu";
const holds = (doc: Y.Doc) => Buffer.from(Y.encodeStateAsUpdate(doc)).includes(Buffer.from(S));

describe("purgeFromYDoc", () => {
  // The last block is written as the codec would not write it (`_` emphasis), so it carries its
  // source markdown as an attribute: the text must go from there too.
  it("replaces the text in text, marks, inline nodes and a block's source, and garbage collection leaves none of it in the bytes", () => {
    const doc = new Y.Doc({ gc: true });
    const md = (x: string) => [`# Keys ${x}`, `Token: ${x} and again ${x}`, `[console](https://console.test/?key=${x})`, `Old: **${x}**`, `![shot](https://img.test/${x}.png)`, `Use _this_ one: ${x}`].join("\n\n");
    applyMarkdownToYDoc(doc, md(S));
    expect(holds(doc)).toBe(true);

    purgeFromYDoc(doc, S);
    expect(holds(doc)).toBe(false);
    // What it says, compared through the codec: how each side spells the marker (escaped, or
    // percent-encoded in a URL) is the codec's business.
    const says = (md: string) => blocksOf(md).map((b) => b.textContent);
    expect(says(yDocToMarkdown(doc))).toEqual(says(md(PURGED)));
    expect(yDocToMarkdown(doc)).toMatch(/console\.test\/\?key=(\[|%5B)removed/);
  });

  it("leaves text typed and deleted earlier out of the bytes too", () => {
    const doc = new Y.Doc({ gc: true });
    const log: Uint8Array[] = [];
    doc.on("update", (u: Uint8Array) => log.push(u));
    applyMarkdownToYDoc(doc, `Key: ${S}`);
    applyMarkdownToYDoc(doc, "Key: rotated");
    // Rebuilt from the log in one transaction, as the write path reads it.
    const rebuilt = new Y.Doc({ gc: true });
    Y.transact(rebuilt, () => log.forEach((u) => Y.applyUpdate(rebuilt, u)));
    purgeFromYDoc(rebuilt, S);
    expect(holds(rebuilt)).toBe(false);
    expect(yDocToMarkdown(rebuilt)).toBe("Key: rotated");
  });
});
