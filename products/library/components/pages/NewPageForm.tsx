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

/** A new doc page: in a space's top level, or (with `parentId`) inside a page. */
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
 * The same, behind one button: a small dialog that opens with the cursor in the title, makes the page
 * on Enter and lands on it, and closes on Escape. With `folder` it makes a folder, a page made to hold
 * pages (`isFolder`), behind a quieter button; with `artifact`, an artifact (§10), which opens on its
 * source editor. A new page may start from one of the space's templates (`NewPageBody`). `size` and
 * `compact` are for a toolbar: on a phone a compact button shows its icon alone, named by its label, and
 * on the narrowest phones New page does too.
 */
export function NewPageDialog({ spaceId, parentId, folder = false, artifact = false, size, compact = false, open, onOpenChange, triggerLabel }: {
  spaceId: string;
  parentId?: string;
  folder?: boolean;
  artifact?: boolean;
  size?: "sm";
  compact?: boolean;
  /** Opened from elsewhere (a phone's menu): the dialog alone, with no button of its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The button's own words where it is not the head's ("Write the first page", in an empty space); the dialog keeps its name. */
  triggerLabel?: string;
}) {
  const label = folder ? "New folder" : artifact ? "New interactive page" : "New page";
  // What an interactive page is, said where it is made: the word alone tells a person nothing.
  const about = artifact ? <DialogDescription>A page made of HTML you write or upload (one file, or a small site as a zip), such as a calculator or a chart. It runs in a frame of its own, kept apart from Vulpes, and its source opens next.</DialogDescription> : null;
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

/**
 * The dialog's form, made as it opens, so a template chosen last time is not chosen again. A new page
 * may start from a template (design §7.2): "Start from" offers the space's (`TemplatePicker`, drawn only
 * where there are some), a template's title fills an empty Title, and the page is made with the
 * template's pages inside it (`newPageAction`). A folder and an artifact start empty.
 */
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
