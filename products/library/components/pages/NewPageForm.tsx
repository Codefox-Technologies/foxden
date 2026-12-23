"use client";

import { useRef, useState } from "react";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { Field, Input } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { createPageAction } from "@/app/(app)/actions";
import { ArtifactIcon, FolderPlusIcon, PlusIcon } from "@/components/icons";
import { newPageAction } from "@/components/templates/actions";
import { TemplatePicker } from "@/components/templates/TemplatePicker";
import type { TemplateListing } from "@/lib/templates/list";

export function NewPageForm({ spaceId, parentId, label = "New page" }: { spaceId: string; parentId?: string; label?: string }) {
  return (
    <ActionForm action={createPageAction} className="lib-row" onError={toastRefusal("Could not make the page.")}>
      <input type="hidden" name="spaceId" value={spaceId} />
      {parentId && <input type="hidden" name="parentId" value={parentId} />}
      <Input name="title" required maxLength={200} placeholder="Title" aria-label={`${label} title`} autoComplete="off" />
      <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Creating…">{label}</SubmitButton>
    </ActionForm>
  );
}

/**
 * `size` and `compact` are for a toolbar: on a phone a compact button shows its icon alone, named by its
 * label.
 */
export function NewPageDialog({ spaceId, parentId, folder = false, artifact = false, size, compact = false, open, onOpenChange, triggerLabel }: {
  spaceId: string;
  parentId?: string;
  folder?: boolean;
  artifact?: boolean;
  size?: "sm";
  compact?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  triggerLabel?: string;
}) {
  const label = folder ? "New folder" : artifact ? "New interactive page" : "New page";
  const about = artifact ? <DialogDescription>A page made of HTML you write or upload (one file, or a small site as a zip), such as a calculator or a chart. It runs in a frame of its own, kept apart from the rest of Documents, and its source opens next.</DialogDescription> : null;
  if (open !== undefined) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>{label}</DialogTitle>
          {about}
          <NewPageBody spaceId={spaceId} parentId={parentId} folder={folder} artifact={artifact} />
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Dialog>
      <DialogTrigger className={`fx-btn${folder || artifact ? "" : " fx-btn-primary"}${size ? ` fx-btn-${size}` : ""}`} aria-label={triggerLabel ?? label}>
        {folder ? <FolderPlusIcon /> : artifact ? <ArtifactIcon /> : <PlusIcon />}
        <span className={compact ? "lib-wide-label" : triggerLabel ? undefined : "lib-roomy-label"}>{triggerLabel ?? label}</span>
      </DialogTrigger>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{label}</DialogTitle>
        {about}
        <NewPageBody spaceId={spaceId} parentId={parentId} folder={folder} artifact={artifact} />
      </DialogContent>
    </Dialog>
  );
}

/** Mounted as the dialog opens, so a template chosen last time is not chosen again. */
function NewPageBody({ spaceId, parentId, folder, artifact }: { spaceId: string; parentId?: string; folder: boolean; artifact: boolean }) {
  const plain = !folder && !artifact;
  const [template, setTemplate] = useState<TemplateListing | null>(null);
  const title = useRef<HTMLInputElement>(null);
  const [untitled, setUntitled] = useState(false);
  return (
    <ActionForm
      action={plain ? newPageAction : createPageAction}
      // The refusal is said once, in the form (a toast of it outlived the page made next); a blank title is marked and
      // the cursor put back in it.
      errorClassName="fx-form-error"
      onError={() => {
        if (title.current?.value.trim()) return;
        setUntitled(true);
        title.current?.focus();
      }}
      className="lib-stack lib-dialog-form"
    >
      <input type="hidden" name="spaceId" value={spaceId} />
      {parentId && <input type="hidden" name="parentId" value={parentId} />}
      {folder && <input type="hidden" name="folder" value="1" />}
      {artifact && <input type="hidden" name="artifact" value="1" />}
      {/* No `required`: a blank title is refused in the product's own words ("Give the page a title."), which the form
          announces and focuses, never the browser's "Please fill out this field". */}
      <Field label={folder ? "Name" : "Title"}>
        <Input ref={title} name="title" maxLength={200} autoComplete="off" data-autofocus="" aria-invalid={untitled || undefined} onChange={() => setUntitled(false)} />
      </Field>
      {plain && (
        <TemplatePicker
          spaceId={spaceId}
          onPick={(picked) => {
            setTemplate(picked);
            if (picked && title.current && !title.current.value.trim()) title.current.value = picked.title;
          }}
        />
      )}
      <DialogFooter>
        <DialogClose type="button" className="fx-btn fx-btn-ghost">Cancel</DialogClose>
        <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Creating…">{folder ? "Create folder" : artifact ? "Create interactive page" : template ? "Create from template" : "Create page"}</SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}
