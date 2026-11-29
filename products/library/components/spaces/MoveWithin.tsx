"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, Field, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { MultiSelect } from "@/packages/brand/react/TagInput";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { movePagesUnderAction } from "@/app/(app)/actions";

const count = (n: number) => (n === 1 ? "1 page" : `${n} pages`);

/** Moves the pages under `parentId` and says where they went; false when none could go (the refusal is said). */
async function moveUnder(pageIds: string[], parentId: string, where: string, one: string | undefined): Promise<boolean> {
  let done: Awaited<ReturnType<typeof movePagesUnderAction>>;
  try {
    done = await movePagesUnderAction(pageIds, parentId || null);
  } catch (err) {
    toastError("Could not move the pages.", err);
    return false;
  }
  if (!done.done?.length) {
    toast(done.error ?? "Could not move the pages.", { tone: "danger" });
    return false;
  }
  const moved = done.done.length;
  toast(one && moved === 1 ? `${one} is in ${where}.` : `${count(moved)} moved to ${where}.`, {
    tone: done.failed ? undefined : "success",
    description: done.failed ? `${count(done.failed)} could not move: ${done.error}` : undefined,
  });
  return true;
}

/**
 * Where in this space a page goes (an existing page reached a folder only by a drag in the sidebar, or by
 * keys only the shortcut sheet named): the top of the space or inside a folder or another page (`placesIn`), as the
 * page's own Move dialog offers it. Moving to another space is its own screen, which shows what goes and what stops
 * being shared before it happens, so it is a link here. The row menu opens it for one page and the bulk bar for a pick.
 */
export function MoveWithinDialog({ pages, current, places, otherSpaceHref, onMoved, onClose }: {
  pages: Array<{ id: string; title: string }>;
  /** Where the page sits now (a parent's id, "" for the top), the field's first answer; "" for a pick. */
  current: string;
  places: Array<{ id: string; label: string }>;
  /** The move screen for one page, offered beside Move. */
  otherSpaceHref?: string;
  onMoved?: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const one = pages.length === 1 ? pages[0]!.title : undefined;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parentId = String(new FormData(event.currentTarget).get("parentId") ?? "");
    const where = places.find((p) => p.id === parentId)?.label ?? "the space";
    setPending(true);
    const ok = await moveUnder(pages.map((p) => p.id), parentId, where, one);
    setPending(false);
    if (!ok) return;
    router.refresh();
    onMoved?.();
    onClose();
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{one ? `Move ${one}` : `Move ${count(pages.length)} within this space`}</DialogTitle>
        <form className="lib-stack lib-dialog-form" onSubmit={(event) => void submit(event)}>
          <Field label="Where in this space" hint={`${one ? "It lands" : "They land"} last there. Drag in the sidebar to put pages in order.`}>
            <Select name="parentId" defaultValue={current} data-autofocus="">
              {places.map((p) => <option key={p.id || "top"} value={p.id}>{p.label}</option>)}
            </Select>
          </Field>
          <DialogFooter>
            {otherSpaceHref && <Link className="fx-btn fx-btn-ghost lib-foot-start" href={otherSpaceHref}>Move to another space</Link>}
            <DialogClose type="button" className="fx-btn fx-btn-ghost">Cancel</DialogClose>
            <Button type="submit" variant="primary" loading={pending}>Move</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * An empty folder's way to fill it with pages that already exist (`pagesForFolder`): pick them by name, and each is put
 * inside, with the pages it holds. New pages, folders and files are the head's buttons.
 */
export function AddExistingPages({ folderId, folder, pages }: { folderId: string; folder: string; pages: Array<{ id: string; label: string }> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  if (!pages.length) return null;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!picked.length) return;
    setPending(true);
    const ok = await moveUnder(picked, folderId, folder, picked.length === 1 ? pages.find((p) => p.id === picked[0])?.label.split(" / ").at(-1) : undefined);
    setPending(false);
    if (!ok) return;
    setOpen(false);
    setPicked([]);
    router.refresh();
  };
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>Add existing pages</Button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent size="sm" closeLabel="Close">
            <DialogTitle>Add pages to {folder}</DialogTitle>
            <DialogDescription>Each page you choose moves into this folder, with the pages inside it.</DialogDescription>
            <form className="lib-stack lib-dialog-form" onSubmit={(event) => void submit(event)}>
              <Field label="Pages">
                <MultiSelect options={pages.map((p) => ({ value: p.id, label: p.label }))} value={picked} onValueChange={setPicked} placeholder="Type a page's name" emptyText="No page here is called that." data-autofocus="" />
              </Field>
              <DialogFooter>
                <DialogClose type="button" className="fx-btn fx-btn-ghost">Cancel</DialogClose>
                <Button type="submit" variant="primary" loading={pending} disabled={!picked.length}>{picked.length > 1 ? `Add ${picked.length} pages` : "Add"}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
