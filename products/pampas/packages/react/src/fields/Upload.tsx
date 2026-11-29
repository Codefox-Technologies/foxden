"use client";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { ApiError, type Strings } from "@codefoxai/pampas-core";
import { useUpload } from "../context";
import type { FieldProps } from "./types";

// A pending (not yet committed) row. In preview mode (no UploadHandle) rows stay inert:
// no progress, no error, never committed. `file` is kept for the single-click Retry.
// `final`: a failure no retry can fix (wrong type, too large) — the row offers Remove only.
interface PendingItem { key: number; file: File; name: string; size: number; pct: number; error: string | null; final?: boolean }

const fmtSize = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;

// Client-side downscale before upload (§10): only for formats browsers can both decode AND
// re-encode (HEIC skips — the server's sharp pass handles it). jsdom (and old engines) lack
// createImageBitmap, so the path is feature-guarded and falls back to the raw file; every
// failure inside also falls back — a too-big original is the server's problem, not a dead end.
async function maybeDownscale(file: File, maxDim: number): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  if (typeof createImageBitmap !== "function") return file;
  try {
    const bmp = await createImageBitmap(file);
    const { width, height } = bmp;
    if (width <= maxDim && height <= maxDim) { bmp.close?.(); return file; }
    const scale = maxDim / Math.max(width, height);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) { bmp.close?.(); return file; }
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, file.type === "image/png" ? undefined : 0.85));
    if (!blob) return file;
    return new File([blob], file.name, { type: file.type });
  } catch { return file; }
}

const mapError = (e: unknown, s: Strings) => e instanceof ApiError ? s.errors[e.code] ?? s.uploadFailed : s.uploadFailed;
// Server refusals the same file can never get past — Retry would only fail again.
const FINAL_CODES = new Set(["upload_type_mismatch", "upload_too_large", "upload_field_invalid", "uploads_closed"]);

// The browser-side twin of the server's accept / size checks, so a wrong file is refused at
// once instead of after a round trip. Accept entries are MIME types, "type/*" or ".ext".
export function refuseLocally(file: File, accept: string[] | undefined, maxBytes: number | undefined): "upload_type_mismatch" | "upload_too_large" | null {
  if (accept?.length) {
    const name = file.name.toLowerCase();
    const type = file.type.toLowerCase();
    const ok = accept.some((raw) => {
      const a = raw.trim().toLowerCase();
      if (a.startsWith(".")) return name.endsWith(a);
      if (a.endsWith("/*")) return type.startsWith(a.slice(0, -1));
      return type === a;
    });
    if (!ok) return "upload_type_mismatch";
  }
  if (maxBytes !== undefined && file.size > maxBytes) return "upload_too_large";
  return null;
}

// Default export for the React.lazy registry entry (fields/index.tsx); the named
// export below keeps direct imports (upload.test.tsx) working unchanged.
export default function UploadField({ field, value, onChange, error, required, strings, id }: FieldProps) {
  const handle = useUpload(); // null = preview: buttons render, nothing commits, no network
  const [pending, setPending] = useState<PendingItem[]>([]);
  // fileId -> display meta for rows committed this session; a mirror-restored answer has no
  // meta (only ids survive the reload), so those rows fall back to showing the id.
  const [meta, setMeta] = useState<Record<string, { name: string; size: number }>>({});
  const nextKey = useRef(0);

  const committed = Array.isArray(value) ? (value as unknown[]).filter((x): x is string => typeof x === "string") : [];
  // Async completions must commit onto the LATEST array, not the one captured when the
  // upload started — two files finishing back-to-back would otherwise drop the first id.
  const committedRef = useRef(committed);
  committedRef.current = committed;

  const maxFiles = field.validation.maxFiles ?? 10;
  const accept = field.validation.accept;
  const imageOnly = !!accept?.length && accept.every((a) => a.trim().startsWith("image/"));
  // A failed row holds no slot: it never reaches the answer, so it must not lock "Add file".
  const live = pending.filter((p) => !p.error).length;
  const atCap = committed.length + live >= maxFiles;

  // Tell the form how many rows are still unsettled (uploading or failed), so Next / Submit
  // can stop on them instead of silently dropping a file the respondent thinks is attached.
  const unsettled = pending.length;
  useEffect(() => {
    handle?.report?.(field.id, unsettled);
  }, [handle, field.id, unsettled]);
  useEffect(() => () => handle?.report?.(field.id, 0), [handle, field.id]);

  const startUpload = (key: number, file: File) => {
    if (!handle) return;
    const h = handle;
    setPending((ps) => ps.map((x) => x.key === key ? { ...x, error: null, pct: 0 } : x));
    void (async () => {
      try {
        const toSend = await maybeDownscale(file, field.validation.maxImageDimension ?? 2560);
        const done = await h.upload(field.id, toSend, (sent, total) => {
          setPending((ps) => ps.map((x) => x.key === key ? { ...x, pct: total ? Math.round((sent / total) * 100) : 100 } : x));
        });
        setMeta((m) => ({ ...m, [done.fileId]: { name: done.name, size: done.size } }));
        setPending((ps) => ps.filter((x) => x.key !== key));
        // Commit dedupe (PR #329 follow-up c): advance the ref SYNCHRONOUSLY before
        // onChange — a second completion in the same tick must diff against THIS array,
        // not the stale one from the last render, or the first fileId gets dropped.
        const next = [...committedRef.current, done.fileId];
        committedRef.current = next;
        onChange(next);
      } catch (e) {
        const final = e instanceof ApiError && FINAL_CODES.has(e.code);
        setPending((ps) => ps.map((x) => x.key === key ? { ...x, error: mapError(e, strings), final } : x));
      }
    })();
  };

  // A removed file is released server-side first (it counts toward Max files until then); a failed
  // call keeps the row and shows the error in the same style as a failed upload.
  const [removeError, setRemoveError] = useState<string | null>(null);
  const removeCommitted = async (fid: string) => {
    setRemoveError(null);
    if (handle?.remove) {
      try { await handle.remove(fid); }
      catch (e) {
        // already gone server-side (unknown to the draft): the row can go
        if (!(e instanceof ApiError && e.code === "upload_not_found")) { setRemoveError(mapError(e, strings)); return; }
      }
    }
    const next = committedRef.current.filter((x) => x !== fid);
    committedRef.current = next;
    onChange(next);
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = ""; // allow re-picking the same file later
    const room = maxFiles - (committed.length + live);
    for (const f of files.slice(0, Math.max(0, room))) {
      const key = nextKey.current++;
      const refused = handle ? refuseLocally(f, accept, field.validation.maxFileBytes) : null;
      if (refused) { setPending((ps) => [...ps, { key, file: f, name: f.name, size: f.size, pct: 0, error: strings.errors[refused] ?? strings.uploadFailed, final: true }]); continue; }
      setPending((ps) => [...ps, { key, file: f, name: f.name, size: f.size, pct: 0, error: null }]);
      startUpload(key, f);
    }
  };

  return (
    <div className="pf-upload">
      {/* The input owns the id: the FieldShell label AND the Add-file label both point at it.
          Visually hidden but focusable — keyboard users tab to it; :focus-visible styles land
          on the Add-file label. image-only accept ⇒ capture offers the OS camera app (§6). */}
      <input
        id={id} type="file" className="pf-upload-input"
        multiple={field.validation.maxFiles !== 1}
        accept={accept?.join(",")}
        capture={imageOnly ? "environment" : undefined}
        disabled={atCap}
        required={required}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : field.hint ? `${id}-hint` : undefined}
        onChange={onPick}
      />
      <label htmlFor={id} className="pf-button pf-button--secondary pf-upload-add" aria-disabled={atCap || undefined}>{strings.uploadAdd}</label>
      {(committed.length > 0 || pending.length > 0) && (
        <ul className="pf-upload-list" aria-live="polite">
          {committed.map((fid) => (
            <li key={fid} className="pf-upload-item">
              <span className="pf-upload-name">{meta[fid]?.name ?? fid}</span>
              {meta[fid] && <span className="pf-upload-size">{fmtSize(meta[fid].size)}</span>}
              <button type="button" className="pf-button pf-button--secondary" onClick={() => void removeCommitted(fid)} aria-label={`${strings.uploadRemove} ${meta[fid]?.name ?? fid}`}>{strings.uploadRemove}</button>
            </li>
          ))}
          {pending.map((p) => (
            <li key={p.key} className="pf-upload-item pf-upload-item--pending">
              <span className="pf-upload-name">{p.name}</span>
              <span className="pf-upload-size">{fmtSize(p.size)}</span>
              {handle && !p.error && <progress className="pf-upload-progress" max={100} value={p.pct} aria-label={`${strings.uploadUploading} ${p.name}`} />}
              {p.error && <>
                <span className="pf-error">{p.error}</span>
                {!p.final && <button type="button" className="pf-button pf-button--secondary" onClick={() => startUpload(p.key, p.file)}>{strings.uploadRetry}</button>}
                <button type="button" className="pf-button pf-button--secondary" onClick={() => setPending((ps) => ps.filter((x) => x.key !== p.key))} aria-label={`${strings.uploadRemove} ${p.name}`}>{strings.uploadRemove}</button>
              </>}
            </li>
          ))}
        </ul>
      )}
      {removeError && <span className="pf-error" role="alert">{removeError}</span>}
    </div>
  );
}

export { UploadField };
