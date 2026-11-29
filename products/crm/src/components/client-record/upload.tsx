"use client";

import { useCallback, useState, type ClipboardEvent, type DragEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useDialogClose } from "@brand/react/Dialog";
import { Field, Input, Textarea } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";
import { ModalFooter } from "@/components/modal";
import { cx } from "@/components/ui";

/**
 * Putting a document on the record (founder: "upload is one
 * gesture"): a file dropped, pasted or picked, or text pasted, goes straight
 * to `/api/client-documents` and is saved. Nothing is asked first: the title
 * comes from the name, the kind is guessed and shown on the card with its
 * one-click change, and the toast says what it was filed as.
 */

/** The file route's cap, said before a byte is sent. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

interface UploadTarget {
  companyId: string;
  dealId?: string | null;
  /** A new version of this document rather than a new document. */
  documentId?: string;
  /** A kind to file it under, instead of the guess (the Profile card's). */
  kind?: string;
}

interface UploadResult {
  error?: string;
  kind?: string;
  kindInferred?: boolean;
  version?: number;
  protected?: { reason: string };
}

/** One POST; the refusal is the route's sentence. */
async function send(target: UploadTarget, part: { file?: File; text?: string; title?: string }): Promise<UploadResult> {
  const form = new FormData();
  form.set("companyId", target.companyId);
  if (target.dealId) form.set("dealId", target.dealId);
  if (target.documentId) form.set("documentId", target.documentId);
  if (target.kind) form.set("kind", target.kind);
  if (part.file) form.set("file", part.file);
  if (part.text !== undefined) form.set("text", part.text);
  if (part.title) form.set("title", part.title);
  const res = await fetch("/api/client-documents", { method: "POST", body: form });
  const body = (await res.json().catch(() => ({}))) as UploadResult;
  if (!res.ok) return { error: body.error ?? (res.status === 413 ? "The file is over 25 MB." : "Could not save that document.") };
  return body;
}

/**
 * Save files or text on the record, one after another, each with its toast,
 * then redraw the page. `kindName` turns a guessed kind's slug into its name.
 */
export function useRecordUpload(target: UploadTarget, kindName: (kind: string) => string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const save = useCallback(
    async (parts: Array<{ file?: File; text?: string; title?: string }>): Promise<boolean> => {
      setBusy(true);
      let saved = 0;
      try {
        for (const part of parts) {
          const name = part.file?.name ?? part.title ?? "The text";
          if (part.file && part.file.size > MAX_UPLOAD_BYTES) {
            toast(`${name} was not saved`, { tone: "danger", description: "It is over 25 MB, the most one document holds." });
            continue;
          }
          const result: UploadResult = await send(target, part).catch((err: unknown) => ({ error: (err as Error).message || "Could not reach the server." }));
          if (result.error) {
            toast(`${name} was not saved`, { tone: "danger", description: result.error });
            continue;
          }
          saved += 1;
          const what = target.documentId
            ? `Saved as version ${result.version ?? ""}`.trim()
            : result.kindInferred && result.kind
              ? `Filed as ${kindName(result.kind)}: change it on the card if that is wrong.`
              : undefined;
          toast(target.documentId ? `${name}: new version saved` : `Saved ${name}`, {
            tone: result.protected ? "info" : "success",
            description: [what, result.protected?.reason].filter(Boolean).join(" ") || undefined,
            ...(result.protected ? { duration: 12_000 } : {}),
          });
        }
      } finally {
        setBusy(false);
      }
      if (saved > 0) router.refresh();
      return saved === parts.length;
    },
    [target, kindName, router],
  );
  return { busy, save };
}

/** What a drop or a paste carried: its files, else its text. */
function partsOf(data: DataTransfer | null): Array<{ file?: File; text?: string }> {
  if (!data) return [];
  const files = [...data.files];
  if (files.length > 0) return files.map((file) => ({ file }));
  const text = data.getData("text/plain");
  return text.trim() ? [{ text }] : [];
}

/**
 * The card's drop and paste target: everything inside it takes a file
 * dropped on it, and a paste while it has focus. The outline shows while a
 * file is held over it.
 */
export function DropZone({
  onParts,
  disabled,
  className,
  label,
  children,
}: {
  onParts: (parts: Array<{ file?: File; text?: string }>) => void;
  disabled?: boolean;
  className?: string;
  /** What a screen reader hears for the zone. */
  label: string;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const take = (parts: Array<{ file?: File; text?: string }>) => {
    if (!disabled && parts.length > 0) onParts(parts);
  };
  return (
    <div
      role="group"
      aria-label={label}
      tabIndex={disabled ? undefined : 0}
      className={cx("outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-[var(--fx-accent)]", over && "bg-[var(--fx-accent-soft)] outline-2 outline-dashed outline-[var(--fx-accent)]", className)}
      onDragOver={(event: DragEvent) => {
        if (disabled || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event: DragEvent) => {
        if (disabled) return;
        event.preventDefault();
        setOver(false);
        take(partsOf(event.dataTransfer));
      }}
      onPaste={(event: ClipboardEvent) => {
        // A paste into a field inside the zone is that field's.
        const target = event.target as HTMLElement;
        if (target.closest("input, textarea, [contenteditable='true']")) return;
        const parts = partsOf(event.clipboardData);
        if (parts.length === 0) return;
        event.preventDefault();
        take(parts);
      }}
    >
      {children}
    </div>
  );
}

/**
 * Pasted Markdown or plain text, in a dialog: the text is required, a title
 * is not (its first line stands in). Closes once it is saved.
 */
export function PasteText({
  save,
  busy,
  submit,
  titled = true,
}: {
  save: (parts: Array<{ text: string; title?: string }>) => Promise<boolean>;
  busy: boolean;
  submit: string;
  /** Ask for a title (a new document), or not (a new version). */
  titled?: boolean;
}) {
  const close = useDialogClose();
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const text = String(form.get("text") ?? "");
        if (!text.trim()) return setError("Paste the text first.");
        setError(null);
        void save([{ text, title: String(form.get("title") ?? "").trim() || undefined }]).then((ok) => ok && close());
      }}
    >
      {titled ? (
        <Field label="Title" hint="Left blank, the first line is the title.">
          <Input name="title" maxLength={200} />
        </Field>
      ) : null}
      <Field label="Text" hint="Markdown or plain text, kept exactly as pasted.">
        <Textarea name="text" rows={12} required data-autofocus className="font-mono text-xs" />
      </Field>
      <ModalFooter label={submit} pending={busy} error={error} />
    </form>
  );
}
