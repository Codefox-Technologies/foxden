"use client";

import { useMemo, useState } from "react";
import { Segmented } from "@/packages/brand/react/Filter";
import { framedHtml } from "@/lib/files/preview";
import { TextFailed, TextWait, useFileText } from "./TextView";

/**
 * An uploaded HTML file in a frame with `sandbox` allowing nothing (no script, cookies, forms or popups)
 * and a policy that loads nothing from the network. The frame is `srcdoc`: there is never a Library URL
 * that renders the bytes.
 */
export function HtmlView({ src, name }: { src: string; name: string }) {
  const [mode, setMode] = useState<"page" | "source">("page");
  const file = useFileText(src, undefined, true);
  const doc = useMemo(() => (file && "text" in file ? framedHtml(file.text) : ""), [file]);
  if (!file) return <TextWait />;
  if ("failed" in file) return <TextFailed />;
  return (
    <div className="lib-view-html">
      <Segmented label="Show" size="sm" options={[{ value: "page", label: "Page" }, { value: "source", label: "Source" }]} value={mode} onValueChange={(v) => setMode(v as "page" | "source")} />
      {mode === "page" ? (
        <iframe className="lib-view-frame" sandbox="" srcDoc={doc} title={name} referrerPolicy="no-referrer" />
      ) : (
        <pre className="lib-view-code lib-view-source" tabIndex={0}>{file.text}</pre>
      )}
    </div>
  );
}
