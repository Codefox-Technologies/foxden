"use client";

import { useRef, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { toastError } from "@/packages/brand/react/Toaster";

const REASONS: Record<string, string> = {
  asset_too_large: "Images can be up to 5 MB.",
  asset_type_unsupported: "Use a PNG, JPEG, WebP or GIF image.",
  asset_unreadable: "That image could not be read.",
};

/**
 * The upload half of an image URL setting: a thumbnail of what is set, an
 * Upload button that stores a file and sets the URL to it, and Remove. The URL
 * field beside it stays the way to point at an image hosted elsewhere.
 */
export function ImageUpload({
  formId,
  label,
  value,
  onChange,
}: {
  formId?: string;
  label: string;
  value?: string;
  onChange: (url: string | undefined) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function upload(file: File) {
    if (!formId) return;
    setBusy(true);
    try {
      const body = new FormData();
      body.set("file", file);
      const res = await fetch(`/api/admin/forms/${encodeURIComponent(formId)}/assets`, { method: "POST", body });
      const json = (await res.json().catch(() => ({}))) as { url?: string; code?: string };
      if (!res.ok || !json.url) {
        toastError(`Could not upload the ${label.toLowerCase()}`, REASONS[json.code ?? ""] ?? res);
        return;
      }
      onChange(json.url);
    } catch (error) {
      toastError(`Could not upload the ${label.toLowerCase()}`, error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      {value ? (
        // eslint-disable-next-line @next/next/no-img-element -- any host the admin typed, not an optimizable asset
        <img src={value} alt={`${label} preview`} className="size-10 rounded border border-border object-cover" />
      ) : null}
      {formId ? (
        <>
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            aria-label={`Upload ${label.toLowerCase()}`}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void upload(file);
            }}
          />
          <Button type="button" variant="ghost" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? "Uploading..." : "Upload"}
          </Button>
        </>
      ) : null}
      {value ? (
        <Button type="button" variant="ghost" onClick={() => onChange(undefined)}>
          Remove
        </Button>
      ) : null}
    </div>
  );
}
