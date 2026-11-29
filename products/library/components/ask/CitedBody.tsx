"use client";

import { EditorState, Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import { useEffect, useRef, useState } from "react";
import { findAnchor, plainText, rangeOf } from "@/lib/comments/quote";
import { schema } from "@/lib/doc/codec";
import editor from "@/components/editor/PageEditor.module.css";
import styles from "./ask.module.css";

/**
 * A doc version an answer cited (design §13.2), read only, with the quote marked where it stands. The quote is found
 * by phase 3's rule for a comment's quote (`findAnchor` over the doc's plain text, lib/comments/quote.ts), the same
 * text Ask quoted from, so what was checked against the passage is found here again; a quote found more than once is
 * marked where it is first. Found nowhere (the version was purged meanwhile), nothing is marked, and it says so.
 */
export function CitedBody({ doc, quote }: { doc: unknown; quote: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<boolean | null>(null);

  useEffect(() => {
    const node = schema.nodeFromJSON(doc);
    const plain = plainText(node);
    const hit = quote ? findAnchor(plain.text, quote) : ({ found: "none" } as const);
    const start = hit.found === "one" ? hit.start : hit.found === "many" ? plain.text.indexOf(quote) : -1;
    const range = start >= 0 ? rangeOf(plain, start, start + quote.length) : null;
    const mark = new Plugin({
      props: { decorations: (state) => (range ? DecorationSet.create(state.doc, [Decoration.inline(range.from, range.to, { nodeName: "mark", class: styles.cited })]) : null) },
    });
    const view = new EditorView({ mount: ref.current! }, { state: EditorState.create({ doc: node, plugins: [mark] }), editable: () => false });
    setFound(Boolean(range));
    if (range) view.dom.querySelector("mark")?.scrollIntoView({ block: "center" });
    return () => view.destroy();
  }, [doc, quote]);

  return (
    <>
      {found === false && quote && <p className={`lib-banner ${styles.banner}`}>The quoted words are no longer in this version.</p>}
      <div ref={ref} className={`lib-doc lib-delivered ${editor.prose}`} aria-label="Cited version" role="document" />
    </>
  );
}
