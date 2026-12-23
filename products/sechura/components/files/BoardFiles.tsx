"use client";

import { Loading, SkeletonText } from "@/packages/brand/react/Skeleton";
import { EmptyState } from "@/packages/brand/react/feedback";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState } from "react";
import { boardFilesAction } from "@/app/(work)/gallery-actions";
import { FILE_KINDS, fileKind } from "@/lib/core/files/kinds";
import type { BoardFiles as Page } from "@/lib/ui/file-gallery";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Select } from "@/components/ui/Select";
import { FileThumb } from "./FileThumb";
import { FileLightbox } from "./Lightbox";
import { formatBytes, formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import "./files.css";

export function BoardFiles({ board, onOpen, onClose }: {
  board: string; onOpen: (id: string) => void; onClose: () => void;
}) {
  const [files, setFiles] = useState<Page["files"]>([]);
  const [field, setField] = useState("");
  const [kind, setKind] = useState("");
  const [lightbox, setLightbox] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let active = true;
    setFiles([]);
    setError("");
    setLoading(true);
    async function read() {
      let before: string | null = null;
      do {
        const res: Awaited<ReturnType<typeof boardFilesAction>> = await attempt(boardFilesAction(board, before));
        if (!active) return;
        if (!res.ok || !res.data) throw new Error(res.error || "Couldn't load the files.");
        const { files, before: next } = res.data;
        setFiles((prev) => [...prev, ...files]);
        before = next;
      } while (before);
    }
    void read().catch((e) => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [board, tries]);
  const places = new Map(files.map((f) => [f.field, f.place]));
  const items = files.filter((f) => (!field || field === f.field) && (!kind || kind === fileKind(f.contentType, f.name)));
  const open = (id: string) => { onClose(); onOpen(id); };
  const n = (k: number) => `${k.toLocaleString("en-GB")} ${k === 1 ? "file" : "files"}`;
  const count = loading || error || !files.length ? "" : items.length === files.length ? `${n(files.length)}. ` : `${items.length.toLocaleString("en-GB")} of ${n(files.length)}. `;
  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="xl" aria-label="Board files">
        <DrawerHeader title="Board files" subtitle={`${count}Select a file to preview it or open the record below it.`} />
        <div className="sx-files-filters">
          <Select label="Field" value={field} onChange={setField}
            options={[{ id: "", label: "All fields" }, ...Array.from(places, ([id, label]) => ({ id, label }))]} />
          <Select label="File type" value={kind} onChange={setKind}
            options={[{ id: "", label: "All types" }, ...FILE_KINDS.map(({ kind: id, label }) => ({ id, label }))]} />
        </div>
        <div className="sx-files-grid" aria-busy={loading}>
          {items.map((f) => (
            <article key={f.lineageId}>
              <button type="button" className="fx-btn fx-btn-ghost sx-files-tile" onClick={() => setLightbox(f.lineageId)} title={f.name}>
                <span className="sx-files-picture"><FileThumb file={f} size="m" /></span>
                <span className="sx-file-name">{f.name}</span>
                <span className="sx-file-meta" title={formatDateTime(f.createdAt)}>{formatBytes(f.sizeBytes)} · {formatRelativeTime(f.createdAt, { dateAfterDays: 7 })}</span>
              </button>
              <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={() => open(f.record.id)} title={f.record.title}>
                <span className="sx-file-name">{f.record.displayId} · {f.record.title}</span>
              </button>
            </article>
          ))}
        </div>
        {error ? <LoadFailed onRetry={() => setTries((n) => n + 1)}>{error}</LoadFailed>
          : loading ? <Loading label="Loading files"><SkeletonText lines={3} /></Loading>
          : !items.length && <EmptyState bare headingLevel={3} filtered={files.length > 0} title={files.length ? "No files match these filters" : "No files on this board yet"}
              hint={files.length ? undefined : "Files added to its records show here."}
              action={files.length ? <button type="button" className="fx-btn fx-btn-sm" onClick={() => { setField(""); setKind(""); }}>Clear filters</button> : undefined} />}
        {lightbox && <FileLightbox items={items} start={lightbox} onClose={() => setLightbox(undefined)} onOpenRecord={open} />}
      </DialogContent>
    </Dialog>
  );
}
