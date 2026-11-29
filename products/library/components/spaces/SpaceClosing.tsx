"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { archiveSpaceAction, deleteSpaceAction, restoreDeletedSpaceAction, spaceHoldingsAction, unarchiveSpaceAction } from "@/app/(app)/spaces/actions";
import { revokeShareAction } from "@/components/shares/actions";
import { orToast } from "@/components/settings/saved";
import type { SpaceHoldings } from "@/lib/spaces/lifecycle";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Spinner } from "@/packages/brand/react/Spinner";
import { toast } from "@/packages/brand/react/toast-store";
import { archiveLines, deleteAfterWords, deleteLines } from "./closing-words";

/** The space a closing control acts on: what its confirm names. */
export interface ClosingSpace {
  id: string;
  name: string;
  /** Its type's name for its spaces together ("Clients"), for the line about the last one. */
  typePlural: string | null;
}

export type ClosingMode = "archive" | "delete";

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/** Archives again, or restores, from a toast's Undo: a failure says so in a toast of its own. */
function useUndo() {
  const router = useRouter();
  return (title: string, run: () => Promise<{ error?: string }>) => () =>
    void orToast(title, async () => {
      const r = await run();
      if (r.error) throw new Error(r.error);
      router.refresh();
    });
}

/**
 * The confirm in front of archiving or deleting a space (0094), one dialog for both: it reads what the space holds when
 * it opens and says, line by line, what stays and what goes. Deleting a space that holds anything asks for its name;
 * one that cannot be deleted (a room elsewhere shows its pages) says why and offers archiving instead. After either,
 * a toast offers Undo. `afterDelete` is where the person goes once the space is gone (its type's list).
 */
export function SpaceClosingDialog({ space, mode, onModeChange, onClose, afterDelete, trashDays }: { space: ClosingSpace; mode: ClosingMode | null; onModeChange: (mode: ClosingMode) => void; onClose: () => void; afterDelete?: string; trashDays: number }) {
  const router = useRouter();
  const undo = useUndo();
  const [holdings, setHoldings] = useState<SpaceHoldings | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const open = mode !== null;
  const nameField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setHoldings(null);
    setFailed(null);
    setTyped("");
    spaceHoldingsAction(space.id)
      .then((r) => {
        if (!live) return;
        if (r.holdings) setHoldings(r.holdings);
        else setFailed(r.error ?? "Could not read what the space holds.");
      })
      .catch(() => live && setFailed("Could not read what the space holds. Check your connection and try again."));
    return () => {
      live = false;
    };
  }, [open, space.id]);

  const archive = async () => {
    setBusy(true);
    await orToast("The space was not archived", async () => {
      const r = await archiveSpaceAction(space.id);
      if (r.error) throw new Error(r.error);
      onClose();
      router.refresh();
      toast(`${space.name} is archived.`, {
        tone: "success",
        description: "It is read only and out of the sidebar. Find it under Archived spaces.",
        action: { label: "Undo", onClick: undo("Could not restore it.", () => unarchiveSpaceAction(space.id)) },
      });
    });
    setBusy(false);
  };

  const remove = async () => {
    setBusy(true);
    await orToast("The space was not deleted", async () => {
      const r = await deleteSpaceAction(space.id, typed);
      if (r.error) throw new Error(r.error);
      onClose();
      if (afterDelete) router.push(afterDelete);
      router.refresh();
      toast(`${space.name} is deleted.`, {
        tone: "success",
        description: `It can be restored for ${trashDays} days, from Deleted spaces.`,
        action: { label: "Undo", onClick: undo("Could not restore it.", () => restoreDeletedSpaceAction(space.id)) },
      });
    });
    setBusy(false);
  };

  const blocked = holdings ? (mode === "delete" ? holdings.cannotDelete : holdings.cannotClose) : null;
  const lines = holdings && mode ? (mode === "archive" ? archiveLines(holdings, space.typePlural) : deleteLines(holdings, space.typePlural)) : [];
  const needsName = mode === "delete" && !!holdings?.nameToDelete;
  const ready = !!holdings && !blocked && (!needsName || same(typed, space.name));
  // The name is asked for once what the space holds has been read: the field takes the focus then, so typing lands in it.
  useEffect(() => {
    if (needsName && !blocked) nameField.current?.focus();
  }, [needsName, blocked]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent size="sm" closeLabel="Close" role={mode === "delete" ? "alertdialog" : "dialog"}>
        <DialogTitle>{mode === "delete" ? `Delete ${space.name}?` : `Archive ${space.name}?`}</DialogTitle>
        <DialogDescription>
          {mode === "delete" ? "It is gone for everyone at once. This is what goes with it." : "For a space that is finished but worth keeping. Nothing in it is deleted."}
        </DialogDescription>
        <form
          className="lib-stack lib-dialog-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) void (mode === "delete" ? remove() : archive());
          }}
        >
          {failed && <Alert tone="danger">{failed}</Alert>}
          {!holdings && !failed && (
            <p className="lib-closing-loading" role="status">
              <Spinner /> Reading what it holds
            </p>
          )}
          {blocked && (
            <Alert tone="warning" title={mode === "delete" ? "It cannot be deleted yet" : "It cannot be archived"}>
              {blocked}
            </Alert>
          )}
          {holdings && !blocked && (
            <>
              {lines.length > 0 ? (
                <ul className="lib-closing-lines">
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : (
                <p>It holds no pages and no rooms.</p>
              )}
              <p className="fx-hint">{mode === "delete" ? deleteAfterWords(trashDays) : "The people managing it can restore it at any time, from its page or from Archived spaces."}</p>
              {needsName && (
                <Field label={`Type the space's name, ${space.name}, to delete it`}>
                  <Input ref={nameField} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
                </Field>
              )}
            </>
          )}
          <DialogFooter>
            <DialogClose type="button" className="fx-btn fx-btn-ghost" disabled={busy}>
              Cancel
            </DialogClose>
            {mode === "delete" && blocked && holdings && !holdings.cannotClose ? (
              <Button type="button" onClick={() => onModeChange("archive")}>
                Archive it instead
              </Button>
            ) : mode === "delete" ? (
              <Button type="submit" variant="danger" disabled={!ready} loading={busy} loadingLabel="Deleting">
                Delete space
              </Button>
            ) : (
              <Button type="submit" variant="primary" disabled={!ready} loading={busy} loadingLabel="Archiving">
                Archive space
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The two closing buttons of a space's settings (its Archive or delete tab), each opening the confirm. */
export function SpaceClosingButton({ space, mode, afterDelete, trashDays }: { space: ClosingSpace; mode: ClosingMode; afterDelete?: string; trashDays: number }) {
  const [open, setOpen] = useState<ClosingMode | null>(null);
  return (
    <>
      <Button type="button" variant={mode === "delete" ? "danger" : undefined} onClick={() => setOpen(mode)}>
        {mode === "delete" ? "Delete this space" : "Archive this space"}
      </Button>
      <SpaceClosingDialog space={space} mode={open} onModeChange={setOpen} onClose={() => setOpen(null)} afterDelete={afterDelete} trashDays={trashDays} />
    </>
  );
}

/**
 * Restores an archived space (`deleted` false) or a deleted one, from its banner or its list. Restoring is safe, so it
 * asks nothing; the toast's Undo archives it again (a deleted space's restore has no undo: deleting asks for its name).
 */
export function RestoreSpaceButton({ spaceId, name, deleted = false, primary = false, small = false }: { spaceId: string; name: string; deleted?: boolean; primary?: boolean; small?: boolean }) {
  const router = useRouter();
  const undo = useUndo();
  const [busy, setBusy] = useState(false);
  const restore = async () => {
    setBusy(true);
    await orToast("The space was not restored", async () => {
      const r = await (deleted ? restoreDeletedSpaceAction(spaceId) : unarchiveSpaceAction(spaceId));
      if (r.error) throw new Error(r.error);
      router.refresh();
      toast(r.notice ?? `${name} is restored.`, {
        tone: "success",
        action: deleted
          ? r.slug
            ? { label: "Open it", onClick: () => router.push(`/s/${r.slug}`) }
            : undefined
          : { label: "Undo", onClick: undo("Could not archive it again.", () => archiveSpaceAction(spaceId)) },
      });
    });
    setBusy(false);
  };
  return (
    <Button type="button" variant={primary ? "primary" : undefined} size={small ? "sm" : undefined} loading={busy} loadingLabel="Restoring" aria-label={`Restore ${name}`} onClick={() => void restore()}>
      Restore
    </Button>
  );
}

/** The line an archived space wears at the top of its screens: what that means, and for its managers the way back. */
export function ArchivedBanner({ spaceId, name, slug, canRestore, by, where = "space" }: { spaceId: string; name: string; slug: string; canRestore: boolean; by?: string | null; where?: "space" | "settings" }) {
  return (
    <Alert
      tone="info"
      live="off"
      className="lib-archived-banner"
      title={`${name} is archived`}
      action={
        canRestore ? (
          <RestoreSpaceButton spaceId={spaceId} name={name} small />
        ) : where === "space" ? (
          <Link className="fx-btn fx-btn-sm" href={`/s/${slug}/settings/people`}>
            See who manages it
          </Link>
        ) : undefined
      }
    >
      {by ? `${by} archived it. ` : ""}It is read only and out of the sidebar, search and Ask. Nothing in it was deleted{canRestore ? ", and restoring it puts it back as it was." : ": the people managing it can restore it."}
    </Alert>
  );
}

/** Stops one share of an archived space's page (its managers', `revokeShare`): the one change an archived space takes. It asks first, because a stopped share is not started again from here. */
export function StopShareButton({ pageId, shareId, page, reaches }: { pageId: string; shareId: string; page: string; reaches: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    if (!(await confirm({ title: `Stop sharing ${page}?`, message: `${reaches} will no longer be able to open it. Sharing it again needs the space restored.`, confirmLabel: "Stop sharing" }))) return;
    setBusy(true);
    await orToast("The share was not stopped", async () => {
      const r = await revokeShareAction(pageId, shareId);
      if (r.error) throw new Error(r.error);
      router.refresh();
      toast(`${page} is no longer shared with ${reaches.charAt(0).toLowerCase()}${reaches.slice(1)}.`, { tone: "success" });
    });
    setBusy(false);
  };
  return (
    <Button type="button" size="sm" variant="danger" loading={busy} loadingLabel="Stopping" aria-label={`Stop sharing ${page} with ${reaches}`} onClick={() => void stop()}>
      Stop
    </Button>
  );
}
