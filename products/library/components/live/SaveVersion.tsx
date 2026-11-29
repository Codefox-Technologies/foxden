"use client";
/**
 * "Save a version" on a live doc (design §6.3, §6.4): a version cut now, with an optional note and an
 * optional name, through the page's provider. A name means one version of the page (0034), so a taken one
 * is said here before anything is saved; rooms and share links offer named versions first.
 */
import { useParams, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { CollabProvider } from "@/lib/collab/client";
import type { SaveResult } from "@/lib/collab/protocol";
import { nameLatestVersionAction, versionNameTakenAction } from "@/app/(app)/p/[id]/history/actions";
import { Field, Input } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Tooltip } from "@/packages/brand/react/Popover";
import { Dialog, DialogContent, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/Toaster";

export const SAVE_WORDS: Record<Exclude<SaveResult, { ok: true }>["reason"], string> = {
  unchanged: "Nothing has changed since the last version.",
  clash: "Saving is paused until the clashes on this page are resolved.",
  offline: "Not connected: the version can be saved once the page is back online.",
  failed: "The version could not be saved. Try again.",
};

export const MAX_NAME = 120;

export function SaveVersion({ provider, paused }: { provider: CollabProvider; paused: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const router = useRouter();
  const pageId = useParams<{ id?: string }>()?.id;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const named = name.replace(/\s+/g, " ").trim();
    if (named && pageId) {
      const taken = await versionNameTakenAction(pageId, named).catch(() => null);
      if (taken) {
        setSaving(false);
        setNameError(taken.error);
        toastError("The version was not saved", new Error(taken.error));
        return;
      }
    }
    const result = await provider.save(note.trim(), named || undefined);
    // Nothing typed since the last version, and a name given: the name goes on that version rather than being dropped.
    if (!result.ok && result.reason === "unchanged" && named && pageId) {
      let latest: Awaited<ReturnType<typeof nameLatestVersionAction>>;
      try {
        latest = await nameLatestVersionAction(pageId, named);
      } catch (err) {
        setSaving(false);
        return void toastError("The version was not named", err);
      }
      setSaving(false);
      if (latest.error) {
        setNameError(latest.error);
        return void toastError("The version was not named", new Error(latest.error));
      }
      setOpen(false);
      setNote("");
      setName("");
      toast(latest.notice ?? "Named.", { tone: "success" });
      return void router.refresh();
    }
    setSaving(false);
    if (!result.ok) return void toast(SAVE_WORDS[result.reason], { tone: result.reason === "unchanged" ? "info" : "danger" });
    setOpen(false);
    setNote("");
    setName("");
    toast(named ? `Saved as version ${result.version}, ${named}.` : `Saved as version ${result.version}.`, { tone: "success" });
    router.refresh();
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip content={paused ? SAVE_WORDS.clash : "What you type is saved as you go. A version marks this point in the page's history, to name, share or come back to."}>
        <DialogTrigger className="fx-editor-tool" aria-label="Save a version" disabled={paused} title={paused ? SAVE_WORDS.clash : undefined}>
          <Icon name="bookmark" />
          <span className="lib-wide-label">Save a version</span>
        </DialogTrigger>
      </Tooltip>
      <DialogContent closeLabel="Close" size="sm">
        <DialogTitle>Save a version</DialogTitle>
        <form className="lib-stack" onSubmit={submit}>
          <Field label="Name (optional)" hint="For a version you will send or pin, such as Sent to Northwind, v2. Rooms and share links offer named versions first." error={nameError}>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
              maxLength={MAX_NAME}
              autoComplete="off"
            />
          </Field>
          <Field label="Note (optional)" hint="What changed, for the page's history.">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} autoComplete="off" />
          </Field>
          <DialogFooter>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={saving}>Save version</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
