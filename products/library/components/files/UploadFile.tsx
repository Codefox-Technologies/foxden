"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { buttonClass } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { UploadIcon } from "@/components/icons";

/**
 * Uploads one file: as a new page in a space (`spaceId`, optionally inside `parentId`), or as a new copy
 * of a file page (`pageId`, against the version on screen, `base`). The browser streams the file as the
 * request body, so nothing holds it whole on the way in (app/api/files). `useUpload` is the upload alone, for a
 * control drawn elsewhere (a phone's menu): the hidden field to render, and `pick`, which opens the file chooser.
 */
export function useUpload(props: { label: string; spaceId?: string; parentId?: string; pageId?: string; base?: number }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [busy, setBusy] = useState(false);

  async function send(file: File) {
    setBusy(true);
    try {
      const q = new URLSearchParams({ name: file.name });
      if (props.pageId) {
        if (props.base !== undefined) q.set("base", String(props.base));
      } else {
        q.set("spaceId", props.spaceId!);
        if (props.parentId) q.set("parentId", props.parentId);
      }
      const res = await fetch(`${props.pageId ? `/api/files/${props.pageId}` : "/api/files"}?${q}`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: file,
      });
      const answer = (await res.json().catch(() => ({}))) as { pageId?: string; version?: number; message?: string };
      if (!res.ok) {
        toast(answer.message ?? "The file could not be uploaded.", { tone: "danger" });
        return;
      }
      toast(props.pageId ? `Uploaded as version ${answer.version}.` : `Uploaded ${file.name}.`, { tone: "success" });
      if (props.pageId) router.refresh();
      else router.push(`/p/${answer.pageId}`);
    } catch {
      toast("The upload was interrupted. Try again.", { tone: "danger" });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  const field = (
    <input
      ref={input}
      id={id}
      type="file"
      hidden
      aria-label={props.label}
      onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        if (file) void send(file);
      }}
    />
  );
  return { field, pick: () => input.current?.click(), busy };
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
        // Compact (a toolbar on a phone): the icon alone, named by the label.
        aria-label={props.compact ? props.label : undefined}
        onClick={pick}
      >
        {(props.icon || props.compact) && <UploadIcon size={props.compact ? 16 : 14} />}
        {props.compact ? <span className="lib-wide-label">{busy ? "Uploading…" : props.label}</span> : busy ? "Uploading…" : props.label}
      </button>
    </>
  );
}
