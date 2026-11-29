"use client";

import { useEffect, useRef } from "react";
import { markdownToDoc } from "@/lib/doc/codec";
import { renderDiff } from "@/lib/history/render";
import editor from "@/components/editor/PageEditor.module.css";
import { focusWideTables } from "@/components/pages/PageBody";
import styles from "./history.module.css";

/**
 * A comparison's reading view (§6.4): the later version as the page body draws it, through the codec,
 * with the words and blocks added and removed since the earlier one marked (lib/history/render.ts), in
 * the editor's prose. In the browser because the schema's DOM rules want a DOM, as `PageBody` is.
 */
export function CompareBody({ before, after }: { before: string; after: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren(renderDiff(markdownToDoc(before), markdownToDoc(after), document));
    // A comparison shows the properties open: a change in them is a change to read.
    for (const details of el.querySelectorAll("details")) details.open = true;
    focusWideTables(el);
  }, [before, after]);
  return <div ref={ref} className={`lib-doc ${editor.prose} ${styles.diff}`} data-empty="Both versions are empty." />;
}
