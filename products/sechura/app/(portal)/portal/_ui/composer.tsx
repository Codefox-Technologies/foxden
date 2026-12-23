"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { SubmitChordHint, useChordFormSubmit } from "@/packages/brand/react/submit-chord";
import { toast } from "@/packages/brand/react/Toaster";
import { CLIENT_UPLOAD } from "@/lib/portal/upload";
import { IconClip } from "./icons";

export const CLIENT_ACCEPT = [...CLIENT_UPLOAD.extensions].map((ext) => `.${ext}`).join(",");

function fileError(files: File[]) {
  if (files.length > CLIENT_UPLOAD.maxFiles) return `Choose up to ${CLIENT_UPLOAD.maxFiles} files at a time. You selected ${files.length}.`;
  if (files.some((file) => !file.size)) return "One of these files is empty. Choose files with content.";
  const big = files.find((file) => file.size > CLIENT_UPLOAD.maxBytes);
  if (big) return `${big.name} is too big. Files can be up to 10 MB each.`;
  if (files.reduce((n, file) => n + file.size, 0) > CLIENT_UPLOAD.maxTotalBytes) return "These files are too big to send together. Send up to 25 MB at a time.";
  return null;
}

/** Files can't go through a server action, so a portal form posts to a route handler. */
export async function postPortal(url: string, data: FormData): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(url, { method: "POST", body: data, credentials: "same-origin", headers: { accept: "application/json" } });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true };
    return { ok: false, error: typeof body.error === "string" ? body.error : "That didn't go through. Please try again." };
  } catch {
    return { ok: false, error: "You seem to be offline. Try again when you're back." };
  }
}

/** A reply composer opened in place closes on Escape, unless there is something in it to lose. */
export function Composer({ recordId, parentId, canAttach, placeholder = "Write a message…", onDone, autoFocus = false }: {
  recordId: string; parentId?: string; canAttach: boolean; placeholder?: string; onDone?: () => void; autoFocus?: boolean;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const problem = fileError(files);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || problem) return;
    const data = new FormData(e.currentTarget);
    if (!String(data.get("body") ?? "").trim()) { setError("Write something first."); return; }
    setBusy(true);
    setError(null);
    const r = await postPortal(`/portal/r/${recordId}/comment`, data);
    setBusy(false);
    if (!r.ok) { setError(r.error ?? null); return; }
    form.current?.reset();
    setFiles([]);
    toast(parentId ? "Reply sent" : "Message sent", { tone: "success" });
    onDone?.();
    router.refresh();
  }
  const chord = useChordFormSubmit(!busy);
  const onKey = (e: KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Escape" && onDone && !busy) {
      e.preventDefault();
      e.stopPropagation();
      if (!files.length && !String(new FormData(e.currentTarget).get("body") ?? "").trim()) onDone();
      return;
    }
    chord(e);
  };

  return (
    <form ref={form} className="px-composer" onSubmit={submit} onKeyDown={onKey} noValidate aria-busy={busy || undefined}>
      {parentId && <input type="hidden" name="parentId" value={parentId} />}
      <label className="px-sr" htmlFor={`body-${parentId ?? recordId}`}>{parentId ? "Your reply" : "Your message"}</label>
      <textarea id={`body-${parentId ?? recordId}`} className="fx-textarea" name="body" maxLength={4000} placeholder={placeholder} autoFocus={autoFocus} aria-required="true"
        aria-invalid={error ? true : undefined} onChange={() => error && setError(null)} />
      {error && <p className="px-error" role="alert">{error}</p>}
      {problem && <p className="px-error" role="alert">{problem}</p>}
      {!problem && files.length > 0 && <div className="px-attach-list" aria-label="Attached">{files.map((f, i) => <span key={i}>{f.name}</span>)}</div>}
      <div className="px-composer-bar">
        {canAttach ? (
          <label className="px-attach fx-btn fx-btn-ghost fx-btn-sm">
            <IconClip />
            <span>Attach</span>
            <input type="file" name="files" multiple accept={CLIENT_ACCEPT} disabled={busy} aria-invalid={problem ? true : undefined} onChange={(e) => setFiles([...(e.currentTarget.files ?? [])])} />
          </label>
        ) : <span className="px-composer-hint">The team here sees everything you write.</span>}
        <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
          <SubmitChordHint className="fx-kbd" />
          {onDone && <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" onClick={onDone}>Cancel</button>}
          <button type="submit" className="fx-btn fx-btn-primary fx-btn-sm" disabled={!!problem} aria-disabled={busy || undefined}>{busy ? "Sending…" : parentId ? "Reply" : "Send"}</button>
        </span>
      </div>
    </form>
  );
}

export function ReplyToggle({ recordId, parentId, canAttach }: { recordId: string; parentId: string; canAttach: boolean }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  // Closed (sent, Cancel or Escape): focus goes back to the Reply that opened it.
  useEffect(() => { if (!open && back.current) { back.current = false; button.current?.focus(); } }, [open]);
  if (!open) return <button ref={button} type="button" className="px-replybtn" onClick={() => setOpen(true)}>Reply</button>;
  return <div style={{ marginTop: 10 }}><Composer recordId={recordId} parentId={parentId} canAttach={canAttach} placeholder="Write a reply…" onDone={() => { back.current = true; setOpen(false); }} autoFocus /></div>;
}

export function UploadButton({ recordId, fieldId, label }: { recordId: string; fieldId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function send(list: File[]) {
    if (!list.length) return;
    const problem = fileError(list);
    if (problem) { toast(problem, { tone: "danger" }); return; }
    const data = new FormData();
    data.set("fieldId", fieldId);
    for (const f of list) data.append("files", f);
    setBusy(true);
    const r = await postPortal(`/portal/r/${recordId}/upload`, data);
    setBusy(false);
    if (!r.ok) { toast(r.error ?? "That upload didn't go through.", { tone: "danger" }); return; }
    toast(list.length === 1 ? "File added" : `${list.length} files added`, { tone: "success" });
    router.refresh();
  }
  return (
    <label className="px-attach fx-btn fx-btn-sm" aria-busy={busy || undefined}>
      <IconClip />
      <span>{busy ? "Uploading…" : label}</span>
      <input type="file" multiple accept={CLIENT_ACCEPT} disabled={busy} onChange={(e) => { void send([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ""; }} />
    </label>
  );
}
