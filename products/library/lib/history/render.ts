import { DOMSerializer, type DOMOutputSpec, type Node } from "@tiptap/pm/model";
import { schema } from "@/lib/doc/codec";
import { diffBlocks, diffWords, MAX_WORD_DIFF, sharesWords, type WordOp } from "./diff";

/**
 * The reading view of a comparison (design §6.4): the later version drawn through the codec's schema,
 * as the page body draws a version, with each block the earlier one lacked marked `data-diff="added"`,
 * each block it had and the later one dropped drawn where it stood and marked `data-diff="removed"`,
 * and inside a changed block the words added in `<ins>` and removed in `<del>`. Every element comes
 * from the schema's own DOM rules, or is made here holding text only: nothing in a version is ever
 * parsed as HTML. `document` is the browser's (a test passes jsdom's).
 */
export function renderDiff(before: Node, after: Node, document: Document): DocumentFragment {
  const ops = diffBlocks(before, after);
  const base = DOMSerializer.fromSchema(schema);
  const keys = new Map<Node, string>();
  ops.forEach((o, i) => o.op !== "removed" && keys.set(o.after, String(i)));
  // The schema's rules, with each block of the later doc keyed so its element can be found again.
  const keyed = new DOMSerializer(
    Object.fromEntries(Object.entries(base.nodes).map(([name, toDOM]) => [name, (node: Node) => withKey(toDOM(node), keys.get(node))])),
    base.marks,
  );
  const fragment = keyed.serializeFragment(after.content, { document }) as DocumentFragment;
  const elements = new Map<string, Element>();
  for (const el of fragment.querySelectorAll("[data-diff-key]")) {
    elements.set(el.getAttribute("data-diff-key")!, el);
    el.removeAttribute("data-diff-key");
  }
  const drawn = (node: Node, mark: "added" | "removed") => {
    const el = base.serializeNode(node, { document }) as Element;
    el.setAttribute("data-diff", mark);
    return el;
  };

  let dropped: Element[] = [];
  ops.forEach((o, i) => {
    if (o.op === "removed") return void dropped.push(drawn(o.before, "removed"));
    const el = elements.get(String(i))!;
    el.before(...dropped);
    dropped = [];
    if (o.op === "added") el.setAttribute("data-diff", "added");
    if (o.op !== "changed") return;
    const was = base.serializeNode(o.before, { document }).textContent ?? "";
    const now = el.textContent ?? "";
    const words = was.length > MAX_WORD_DIFF || now.length > MAX_WORD_DIFF ? null : diffWords(was, now);
    if (words && sharesWords(words)) return markWords(el, words, document);
    el.before(drawn(o.before, "removed"));
    el.setAttribute("data-diff", "added");
  });
  fragment.append(...dropped);
  return fragment;
}

/** A node's DOM spec with `data-diff-key` on its outermost element. */
function withKey(spec: DOMOutputSpec, key: string | undefined): DOMOutputSpec {
  if (key === undefined) return spec;
  if (Array.isArray(spec)) {
    const [tag, second, ...rest] = spec as unknown as [string, unknown, ...unknown[]];
    const attrs = second !== null && typeof second === "object" && !Array.isArray(second) && !("nodeType" in second) ? (second as Record<string, unknown>) : null;
    return (attrs ? [tag, { ...attrs, "data-diff-key": key }, ...rest] : [tag, { "data-diff-key": key }, ...spec.slice(1)]) as unknown as DOMOutputSpec;
  }
  const dom = (spec as { dom?: unknown }).dom ?? spec;
  if (dom && typeof (dom as Element).setAttribute === "function") (dom as Element).setAttribute("data-diff-key", key);
  return spec;
}

const SHOW_TEXT = 4; // NodeFilter.SHOW_TEXT

/**
 * Marks a word diff on a block's own text nodes: an added run is wrapped in `<ins>` (a run crossing a
 * mark, a link or bold, is wrapped piece by piece), and a removed run is put back as `<del>` where it
 * stood. The diff was made from this block's `textContent`, so its kept and added runs are exactly the
 * block's text, in order.
 */
function markWords(block: Element, words: WordOp[], document: Document): void {
  const walker = document.createTreeWalker(block, SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  let t = 0;
  let at = 0;
  const pass = (length: number, wrap: boolean) => {
    while (length > 0 && t < texts.length) {
      let node = texts[t]!;
      if (at === node.length) {
        t++;
        at = 0;
        continue;
      }
      const n = Math.min(node.length - at, length);
      length -= n;
      if (!wrap) {
        at += n;
        continue;
      }
      if (at > 0) node = texts[t] = node.splitText(at);
      if (n < node.length) texts.splice(t + 1, 0, node.splitText(n));
      const ins = document.createElement("ins");
      node.replaceWith(ins);
      ins.append(node);
      t++;
      at = 0;
    }
  };
  for (const w of words) {
    if (w.op !== "removed") {
      pass(w.text.length, w.op === "added");
      continue;
    }
    const del = document.createElement("del");
    del.textContent = w.text;
    const node = texts[t];
    if (!node) block.append(del);
    else if (at === 0) node.before(del);
    else if (at === node.length) node.after(del);
    else {
      texts.splice(t + 1, 0, node.splitText(at));
      node.after(del);
      t++;
      at = 0;
    }
  }
}
