"use client";

import { Loading, SkeletonText } from "@/packages/brand/react/Skeleton";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink, History, RotateCcw, Upload, X } from "lucide-react";
import { formatBytes, formatDateTime, formatRelativeTime } from "@codefox/shared/format/index.ts";
import type { FileVersions, FileView } from "@/lib/core/card/files";
import { fileKind, previewOf } from "@/lib/core/files/kinds";
import type { Id } from "@/lib/core/types";
import { loadFileVersionsAction, restoreFileVersionAction } from "@/app/(work)/actions";
import { Dialog, DialogContent, DialogTitle } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { NESTED } from "@/components/record/nested";
import { KIND_COLOUR, KindIcon, extOf } from "./FileThumb";
import "./files.css";

/** Every byte comes through the file routes, which check the viewer's access on each request. */
export interface LightboxItem {
  id: Id; lineageId: Id; name: string; contentType: string; sizeBytes: number; createdAt: Date | string;
  uploadedByName: string | null; version: number; versionCount: number;
  /** Where it lives, said under its name ("Photos", "On the card", "In an update"). */
  place?: string;
  /** The files gallery: the record it is on. */
  record?: { id: Id; title: string; displayId: string };
  /** Whether it has versions at all (an update's file has none). */
  versioned?: boolean;
  /** Whether the viewer may upload a new version of it and restore old ones (the server decides again). */
  changeable?: boolean;
}

type Shown = Pick<LightboxItem, "id" | "name" | "contentType" | "sizeBytes" | "createdAt" | "uploadedByName" | "version">;

export function FileLightbox({ items, start, onClose, onOpenRecord, onChanged, uploadVersion }: {
  items: readonly LightboxItem[];
  /** The lineage it opens on. */
  start: Id;
  onClose: () => void;
  onOpenRecord?: (recordId: Id) => void;
  /** After a restore or an upload: the owner reloads the files. */
  onChanged?: () => void;
  /** Uploads `file` as a new version of `item`; true when it landed. */
  uploadVersion?: (item: LightboxItem, file: File) => Promise<boolean>;
}) {
  // Follows the lineage, not the id: a new version (a new id) stays on screen when the list reloads.
  const [lineage, setLineage] = useState<Id>(start);
  const at = Math.max(0, items.findIndex((i) => i.lineageId === lineage));
  const item = items[at];
  const [panel, setPanel] = useState(false);
  const [versions, setVersions] = useState<FileVersions | null>(null);
  const [viewing, setViewing] = useState<FileView | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const go = useCallback((step: number) => {
    if (items.length < 2) return;
    const next = items[(at + step + items.length) % items.length]!;
    setLineage(next.lineageId);
    setViewing(null);
  }, [items, at]);

  const fileId = item?.id;
  useEffect(() => {
    let active = true;
    setVersions(null);
    setUnread(null);
    if (panel && fileId) void attempt(loadFileVersionsAction(fileId)).then((res) => {
      if (!active) return;
      if (res.ok && res.data) setVersions(res.data);
      else setUnread(res.error ?? "Couldn't load the versions.");
    });
    return () => { active = false; };
  }, [panel, fileId, tries]);

  const onKey = (e: KeyboardEvent<HTMLDialogElement>) => {
    const t = e.target as HTMLElement;
    // A focused player or field keeps its own arrows (seeking, the caret).
    if (t.closest("video, audio, input, textarea, select, iframe")) return;
    if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
  };

  if (!item) return null;
  const shown: Shown = viewing ?? item;
  const versioned = item.versioned !== false;
  const canVersion = versioned && !!item.changeable;

  async function restore(v: FileView) {
    setBusy(true);
    const res = await attempt(restoreFileVersionAction({ fileId: v.id }));
    setBusy(false);
    if (!res.ok || !res.data) return void toast(res.error ?? "That version wasn't restored.", { tone: "danger" });
    toast(`Version ${v.version} is back as version ${res.data.version}.`, { tone: "success" });
    setViewing(null);
    onChanged?.();
  }

  async function upload(list: File[]) {
    const f = list[0];
    if (!f || !uploadVersion) return;
    setBusy(true);
    const ok = await uploadVersion(item!, f).catch((e) => { toastError("The new version wasn't uploaded", e); return false; });
    setBusy(false);
    if (ok) { setViewing(null); onChanged?.(); }
  }

  const total = items.length;
  return (
    <Dialog open onClose={onClose}>
      <DialogContent {...NESTED} size="xl" className="sx-lightbox" aria-label={shown.name} onKeyDown={onKey} data-panel={panel || undefined}>
        <header className="sx-lb-head">
          <div className="sx-lb-name">
            <DialogTitle className="sx-lb-title">{shown.name}</DialogTitle>
            <p className="sx-lb-meta">
              {item.record && <><span className="sx-lb-record">{item.record.displayId} · {item.record.title}</span> · </>}
              {item.place && <>{item.place} · </>}
              {item.versionCount > 1 || viewing ? <span className="sx-lb-version" data-old={viewing && viewing.id !== item.id ? true : undefined}>Version {shown.version}{viewing && viewing.id !== item.id ? ` of ${item.versionCount}` : ""}</span> : null}
              {item.versionCount > 1 || viewing ? " · " : null}
              {formatBytes(shown.sizeBytes)} · <span title={formatDateTime(shown.createdAt)}>{shown.uploadedByName ? `${shown.uploadedByName}, ` : ""}{formatRelativeTime(shown.createdAt, { dateAfterDays: 7 })}</span>
            </p>
          </div>
          <div className="sx-lb-tools">
            {total > 1 && <span className="sx-lb-count" aria-live="polite">{at + 1} of {total}</span>}
            {item.record && onOpenRecord && (
              <button type="button" className="fx-btn fx-btn-sm sx-lb-btn" onClick={() => onOpenRecord(item.record!.id)}>
                <ExternalLink size={16} strokeWidth={1.75} aria-hidden />Open {item.record.displayId}
              </button>
            )}
            {versioned && (
              <button type="button" className="fx-btn fx-btn-sm sx-lb-btn" aria-pressed={panel} onClick={() => setPanel((p) => !p)}>
                <History size={16} strokeWidth={1.75} aria-hidden />Versions{item.versionCount > 1 ? ` (${item.versionCount})` : ""}
              </button>
            )}
            <a className="fx-btn fx-btn-sm sx-lb-btn" href={`/api/files/${shown.id}`} download={shown.name}>
              <Download size={16} strokeWidth={1.75} aria-hidden />Download
            </a>
            <button type="button" className="sx-icon-btn sx-lb-close" aria-label="Close" onClick={onClose}><X size={20} strokeWidth={1.75} aria-hidden /></button>
          </div>
        </header>
        <div className="sx-lb-body">
          <div className="sx-lb-stage">
            {total > 1 && <button type="button" className="sx-icon-btn sx-lb-arrow" data-side="prev" aria-label="Previous file" onClick={() => go(-1)}><ChevronLeft size={24} strokeWidth={1.75} aria-hidden /></button>}
            <Stage key={shown.id} file={shown} />
            {total > 1 && <button type="button" className="sx-icon-btn sx-lb-arrow" data-side="next" aria-label="Next file" onClick={() => go(1)}><ChevronRight size={24} strokeWidth={1.75} aria-hidden /></button>}
          </div>
          {panel && (
            <aside className="sx-lb-versions" aria-label="Versions">
              <div className="sx-lb-vhead">
                <h3>Versions</h3>
                {canVersion && uploadVersion && (
                  <>
                    <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy} onClick={() => picker.current?.click()}>
                      <Upload size={16} strokeWidth={1.75} aria-hidden />Upload new version
                    </button>
                    <input ref={picker} type="file" hidden tabIndex={-1} aria-label="Choose the new version"
                      onChange={(e) => { const list = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void upload(list); }} />
                  </>
                )}
              </div>
              {unread ? <LoadFailed onRetry={() => setTries((n) => n + 1)}>{unread}</LoadFailed>
                : !versions ? <Loading label="Loading versions"><SkeletonText lines={3} /></Loading> : (
                <ol className="sx-lb-vlist">
                  {versions.versions.map((v) => {
                    const current = v.id === versions.current;
                    const looking = (viewing?.id ?? item.id) === v.id;
                    return (
                      <li key={v.id} className="sx-lb-v" data-current={current || undefined} data-looking={looking || undefined}>
                        <button type="button" className="sx-lb-vpick" aria-current={looking ? "true" : undefined} onClick={() => setViewing(current ? null : v)}>
                          <span className="sx-lb-vnum">Version {v.version}{current && <span className="sx-lb-vtag">Current</span>}</span>
                          <span className="sx-lb-vby">{v.uploadedByName ?? "Someone"} · <span title={formatDateTime(v.createdAt)}>{formatRelativeTime(v.createdAt, { dateAfterDays: 7 })}</span></span>
                          <span className="sx-lb-vby">{v.name !== item.name ? `${v.name} · ` : ""}{formatBytes(v.sizeBytes)}{v.restoredFrom ? ` · restored from version ${versions.versions.find((x) => x.id === v.restoredFrom)?.version ?? "?"}` : ""}</span>
                        </button>
                        <span className="sx-lb-vacts">
                          <a className="sx-icon-btn" href={`/api/files/${v.id}`} download={v.name} aria-label={`Download version ${v.version}`} title="Download"><Download size={16} strokeWidth={1.75} aria-hidden /></a>
                          {!current && canVersion && (
                            <button type="button" className="fx-btn fx-btn-xs" disabled={busy} onClick={() => void restore(v)}>
                              <RotateCcw size={14} strokeWidth={1.75} aria-hidden />Restore
                            </button>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </aside>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Stage({ file }: { file: Shown }) {
  const preview = previewOf(file.contentType, file.name);
  const [failed, setFailed] = useState(false);
  const src = `/api/files/${file.id}/view`;
  const kind = useMemo(() => fileKind(file.contentType, file.name), [file.contentType, file.name]);
  if (preview && !failed) {
    if (preview === "image") return <img className="sx-lb-img" src={src} alt={file.name} onError={() => setFailed(true)} />;
    if (preview === "pdf") return <iframe className="sx-lb-pdf" src={src} title={file.name} />;
    if (preview === "video") return <video className="sx-lb-video" src={src} controls preload="metadata" aria-label={file.name} onError={() => setFailed(true)} />;
  }
  return (
    <div className="sx-lb-none">
      <span className="sx-lb-kind" data-colour={KIND_COLOUR[kind]}><KindIcon kind={kind} size={24} name={file.name} /><span>{extOf(file.name) || "FILE"}</span></span>
      {preview === "audio" && !failed ? <audio className="sx-lb-audio" src={src} controls preload="metadata" aria-label={file.name} onError={() => setFailed(true)} />
        : <p>{failed ? "This file can't be shown here." : "There's no preview for this kind of file."} Download it to open it.</p>}
      <a className="fx-btn fx-btn-primary" href={`/api/files/${file.id}`} download={file.name}><Download size={16} strokeWidth={1.75} aria-hidden />Download {extOf(file.name) || "file"}</a>
    </div>
  );
}
