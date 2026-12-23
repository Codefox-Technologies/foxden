"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { newKey } from "@/components/new-key";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Progress } from "@/packages/brand/react/Notice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { UploadIcon } from "@/components/icons";

type Selection = { file: File; key: string; url: string };
type Upload = Selection & ({ state: "sending"; progress: number } | { state: "checking" } | { state: "stopped"; message: string });

/**
 * As a new page in a space (`spaceId`, optionally inside `parentId`), or as a new copy of a file page
 * (`pageId`, against the version on screen, `base`). The browser streams the file as the request body, so
 * nothing holds it whole.
 */
export function useUpload(props: { label: string; spaceId?: string; parentId?: string; pageId?: string; base?: number }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [upload, setUpload] = useState<Upload | null>(null);
  const active = useRef<XMLHttpRequest | null>(null);
  const busy = !!upload && upload.state !== "stopped";

  useEffect(() => {
    setUpload(null);
    return () => {
      const current = active.current;
      active.current = null;
      current?.abort();
    };
  }, [props.pageId, props.spaceId, props.parentId]);

  function start(file: File) {
    const q = new URLSearchParams({ name: file.name });
    if (props.pageId) {
      if (props.base !== undefined) q.set("base", String(props.base));
    } else {
      q.set("spaceId", props.spaceId!);
      if (props.parentId) q.set("parentId", props.parentId);
    }
    const url = `${props.pageId ? `/api/files/${props.pageId}` : "/api/files"}?${q}`;
    send({ file, key: newKey(), url }, "upload");
  }

  // Check again on Retry, even after an earlier negative check. Never resend on an inconclusive answer.
  function send({ file, key, url }: Selection, mode: "upload" | "check" | "retry", reason = "The upload was interrupted.") {
    if (active.current) return;
    const selection = { file, key, url };
    const checking = mode !== "upload";
    const xhr = new XMLHttpRequest();
    active.current = xhr;
    const stop = (message: string) => setUpload({ ...selection, state: "stopped", message });
    const uncertain = (message: string) => {
      if (checking) stop("Could not confirm whether the file was saved. Retry will check again before uploading.");
      else send(selection, "check", message);
    };
    const interrupted = (message: string) => {
      if (active.current !== xhr) return;
      active.current = null;
      uncertain(message);
    };

    setUpload(checking ? { ...selection, state: "checking" } : { ...selection, state: "sending", progress: 0 });
    xhr.open("POST", url);
    xhr.responseType = "json";
    if (checking) xhr.timeout = 15_000;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Upload-Id", key);
    xhr.setRequestHeader("X-Upload-Size", String(file.size));
    if (checking) xhr.setRequestHeader("X-Upload-Check", "1");
    else xhr.upload.onprogress = (event) => {
      if (active.current === xhr && event.lengthComputable && event.total) {
        setUpload({ ...selection, state: "sending", progress: Math.floor(100 * event.loaded / event.total) });
      }
    };
    xhr.onabort = () => interrupted("Transfer cancelled. No saved copy has been confirmed yet.");
    xhr.onerror = xhr.ontimeout = () => interrupted("The upload was interrupted.");
    xhr.onload = () => {
      if (active.current !== xhr) return;
      active.current = null;
      const answer = xhr.response;
      if (xhr.status >= 400 && xhr.status < 500 && answer?.message) return stop(answer.message);
      if (xhr.status >= 200 && xhr.status < 300) {
        if (checking && answer?.received === false) {
          if (mode === "retry") send(selection, "upload");
          else stop(reason);
          return;
        }
        if (typeof answer?.pageId === "string" && Number.isInteger(answer.version)) {
          setUpload(null);
          toast(props.pageId ? `Uploaded as version ${answer.version}.` : `Uploaded ${file.name}.`, { tone: "success" });
          if (props.pageId) router.refresh();
          else router.push(`/p/${answer.pageId}`);
          return;
        }
      }
      uncertain("The upload could not be confirmed.");
    };
    xhr.send(checking ? null : file);
  }

  const field = (
    <>
      <input
        ref={input}
        id={id}
        type="file"
        hidden
        aria-label={props.label}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) start(file);
          e.currentTarget.value = "";
        }}
      />
      {upload && createPortal(
        <Dialog open onClose={() => setUpload(null)}>
          <DialogContent size="sm" dismissible={!busy}>
            <DialogTitle>Upload file</DialogTitle>
            <DialogDescription>{upload.file.name}</DialogDescription>
            {upload.state === "stopped" ? (
              <p role="alert">{upload.message}</p>
            ) : upload.state === "checking" ? (
              <p role="status">Checking whether the file was saved…</p>
            ) : (
              <Progress label={upload.progress === 100 ? "Saving file…" : "Uploading"} value={upload.progress} showValue />
            )}
            <DialogFooter>
              {upload.state === "stopped" ? (
                <>
                  <Button onClick={() => setUpload(null)}>Discard</Button>
                  <Button variant="primary" onClick={() => send(upload, "retry")}>Retry</Button>
                </>
              ) : (
                <Button onClick={() => active.current?.abort()}>Cancel</Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>,
        document.body,
      )}
    </>
  );
  return { field, pick: () => { if (!upload) input.current?.click(); }, busy };
}

export function UploadFile(props: { label: string; spaceId?: string; parentId?: string; pageId?: string; base?: number; primary?: boolean; variant?: "primary" | "secondary" | "ghost"; size?: "sm"; icon?: boolean; compact?: boolean }) {
  const { field, pick, busy } = useUpload(props);
  return (
    <>
      {field}
      <button
        type="button"
        className={buttonClass({ variant: props.variant ?? (props.primary ? "primary" : "ghost"), size: props.size })}
        disabled={busy}
        aria-busy={busy}
        aria-label={props.compact ? props.label : undefined}
        onClick={pick}
      >
        {(props.icon || props.compact) && <UploadIcon size={props.compact ? 16 : 14} />}
        {props.compact ? <span className="lib-wide-label">{busy ? "Uploading…" : props.label}</span> : busy ? "Uploading…" : props.label}
      </button>
    </>
  );
}
