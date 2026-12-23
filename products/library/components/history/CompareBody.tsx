"use client";

import { useEffect, useRef } from "react";
import { markdownToDoc } from "@/lib/doc/codec";
import { renderDiff } from "@/lib/history/render";
import editor from "@/components/editor/PageEditor.module.css";
import { focusWideTables } from "@/components/pages/PageBody";
import styles from "./history.module.css";

/** In the browser because the schema's DOM rules want a DOM. */
export function CompareBody({ before, after }: { before: string; after: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren(renderDiff(markdownToDoc(before), markdownToDoc(after), document));
    for (const details of el.querySelectorAll("details")) details.open = true;
    focusWideTables(el);
  }, [before, after]);
  return <div ref={ref} className={`lib-doc ${editor.prose} ${styles.diff}`} data-empty="Both versions are empty." />;
}
