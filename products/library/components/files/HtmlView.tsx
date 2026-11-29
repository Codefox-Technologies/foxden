"use client";

import { useMemo, useState } from "react";
import { Segmented } from "@/packages/brand/react/Filter";
import { framedHtml } from "@/lib/files/preview";
import { TextFailed, TextWait, useFileText } from "./TextView";

/**
 * An uploaded HTML file, drawn as a page in a frame that can do nothing but draw it (`framedHtml`,
 * lib/files/preview.ts): `sandbox` with nothing allowed, so no script, no cookies, no forms, no popups,
 * and a policy that loads nothing from the network. Its source is one switch away.
 *
 * Its bytes come from the download route, never a Library URL that renders them: the frame is `srcdoc`.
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
