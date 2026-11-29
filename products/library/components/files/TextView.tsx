"use client";

import { useEffect, useMemo, useState } from "react";
import { formatBytes } from "@codefox/shared/format";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { PageBody } from "@/components/pages/PageBody";
import { CSV_ROWS, parseCsv, TEXT_CAP } from "@/lib/files/preview";

type Text = { text: string; total: number; whole: boolean } | { failed: true } | null;

/**
 * A text file's bytes, read in the browser: the first `TEXT_CAP` of them (one byte range), or all of
 * them once the reader asks. The same route serves the download, so it answers to the same check.
 */
export function useFileText(src: string, size: number | undefined, all: boolean): Text {
  const [text, setText] = useState<Text>(null);
  useEffect(() => {
    let live = true;
    const capped = !all && (size === undefined || size > TEXT_CAP);
    fetch(src, { credentials: "same-origin", headers: capped ? { range: `bytes=0-${TEXT_CAP - 1}` } : {} })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const total = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? size ?? 0);
        const bytes = await res.arrayBuffer();
        if (live) setText({ text: new TextDecoder().decode(bytes), total, whole: res.status !== 206 || bytes.byteLength >= total });
      })
      .catch(() => live && setText({ failed: true }));
    return () => {
      live = false;
    };
  }, [src, size, all]);
  return text;
}

export function TextWait() {
  return (
    <div className="lib-view-wait" aria-busy="true" aria-label="Loading the file">
      <Skeleton height={14} width="70%" />
      <Skeleton height={14} width="92%" />
      <Skeleton height={14} width="84%" />
      <Skeleton height={14} width="60%" />
    </div>
  );
}

export const TextFailed = () => <p className="lib-muted">This file could not be read here. Download it to open it.</p>;

/** Markdown drawn as a page, CSV as a table, JSON indented, anything else as it is, in the mono face. */
export function TextView({ src, name, size, kind }: { src: string; name: string; size?: number; kind: "markdown" | "csv" | "json" | "text" }) {
  const [all, setAll] = useState(false);
  const file = useFileText(src, size, all);
  if (!file) return <TextWait />;
  if ("failed" in file) return <TextFailed />;
  return (
    <div className="lib-view-text">
      {!file.whole && (
        <p className="lib-view-cut" role="status">
          Showing the first {formatBytes(TEXT_CAP)} of {formatBytes(file.total)}.{" "}
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => setAll(true)}>
            Show all
          </button>
        </p>
      )}
      {kind === "markdown" ? (
        <PageBody markdown={file.text} empty="This file is empty." />
      ) : kind === "csv" ? (
        <CsvTable text={file.text} tabs={/\.tsv$/i.test(name)} />
      ) : (
        <pre className="lib-view-code" tabIndex={0}>{kind === "json" && file.whole ? pretty(file.text) : file.text}</pre>
      )}
    </div>
  );
}

function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

function CsvTable({ text, tabs }: { text: string; tabs: boolean }) {
  const rows = useMemo(() => parseCsv(text, tabs ? "\t" : ","), [text, tabs]);
  if (!rows.length) return <p className="lib-muted">This file is empty.</p>;
  const [head, ...body] = rows;
  return (
    <>
      <div className="fx-table-wrap lib-view-table" tabIndex={0}>
        <table className="fx-table">
          <thead>
            <tr>{head.map((cell, i) => <th key={i} scope="col">{cell}</th>)}</tr>
          </thead>
          <tbody>
            {body.slice(0, CSV_ROWS).map((row, r) => (
              <tr key={r}>{row.map((cell, i) => <td key={i}>{cell}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {body.length > CSV_ROWS && <p className="lib-view-cut">The first {CSV_ROWS} of {body.length} rows. Download it for the rest.</p>}
    </>
  );
}
