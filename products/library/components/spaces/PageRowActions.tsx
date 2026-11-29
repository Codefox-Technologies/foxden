"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Field, Input } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/toast-store";
import { renamePageAction, restorePagesAction, trashPagesAction } from "@/app/(app)/actions";
import { orToast, toastRefusal } from "@/components/settings/saved";
import { NewPageDialog } from "@/components/pages/NewPageForm";
import { MoveWithinDialog } from "./MoveWithin";
import { placesOf } from "./move-places";
import type { SpaceTreeNode } from "./SpaceTree";

/** What a row's menu needs of its list: the space new pages go into, how long its trash keeps a page, and its pages, for where in it a page may move. */
export interface PageRowOptions {
  spaceId: string;
  trashDays: number;
  spaceName: string;
  nodes: readonly SpaceTreeNode[];
}

const pages = (n: number) => (n === 1 ? "1 page" : `${n} pages`);

/**
 * One page's actions in a space's list, behind the row's one named button (den canon v9, 7.5), for a person who may
 * change the pages: a new page inside it, Rename, Move (where in this space, a folder or the top, with the way to the
 * move screen for another space) and Move to the trash, which asks nothing and offers Undo, as the page's own does.
 * What the bulk bar does for a pick, this does for the row under the pointer, so one page never needs a tick first.
 */
export function PageRowActions({ page, inside, options }: { page: { id: string; title: string; folder: boolean }; /** How many pages it holds, at any depth. */ inside: number; options: PageRowOptions }) {
  const router = useRouter();
  const [open, setOpen] = useState<"new" | "rename" | "move" | null>(null);
  const trash = async () => {
    const done = await trashPagesAction([page.id]);
    if (!done.done?.length) return { error: done.error ?? "Could not move the page to the trash." };
    router.refresh();
    toast(`${page.title} is in the trash.`, {
      description: `${inside ? `The ${pages(inside)} inside it went too. ` : ""}The space's trash keeps ${inside ? "them" : "it"} for ${options.trashDays} days.`,
      duration: 8000,
      action: {
        label: "Undo",
        onClick: () =>
          void orToast("Could not undo it.", async () => {
            const back = await restorePagesAction([page.id]);
            if (back.error) toast(back.error, { tone: "danger" });
            else if (back.notice) toast(back.notice, { tone: "info" });
            router.refresh();
          }),
      },
    });
  };
  const actions: RowAction[] = [
    { label: page.folder ? "New page in this folder" : "New page inside", run: () => setOpen("new") },
    { label: "Rename", run: () => setOpen("rename") },
    { label: "Move", run: () => setOpen("move") },
    { label: "Move to the trash", tone: "danger", run: trash },
  ];
  return (
    <>
      <RowActions label={`Actions for ${page.title}`} actions={actions} />
      {open === "move" && (
        <MoveWithinDialog
          pages={[page]}
          current={options.nodes.find((n) => n.id === page.id)?.parentId ?? ""}
          places={placesOf(options.nodes, [page.id], options.spaceName)}
          otherSpaceHref={`/p/${page.id}/move`}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "new" && <NewPageDialog spaceId={options.spaceId} parentId={page.id} open onOpenChange={(next) => !next && setOpen(null)} />}
      {open === "rename" && (
        <Dialog open onOpenChange={(next) => !next && setOpen(null)}>
          <DialogContent size="sm" closeLabel="Close">
            <DialogTitle>Rename {page.folder ? "folder" : "page"}</DialogTitle>
            <ActionForm
              action={renamePageAction}
              className="lib-stack lib-dialog-form"
              onError={toastRefusal(page.folder ? "Could not rename the folder." : "Could not rename the page.")}
              onSuccess={(state) => {
                setOpen(null);
                if (state.notice) toast(state.notice, { tone: "success" });
              }}
            >
              <input type="hidden" name="pageId" value={page.id} />
              <Field label={page.folder ? "Name" : "Title"}>
                <Input name="title" defaultValue={page.title} maxLength={200} autoComplete="off" data-autofocus="" />
              </Field>
              <DialogFooter>
                <DialogClose type="button" className="fx-btn fx-btn-ghost">Cancel</DialogClose>
                <button type="submit" className="fx-btn fx-btn-primary">Rename</button>
              </DialogFooter>
            </ActionForm>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
