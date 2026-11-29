"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { Field, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { useBulkSelect } from "@/packages/brand/react/Selection";
import { toast, toastError } from "@/packages/brand/react/toast-store";
import { restorePagesAction, trashPagesAction } from "@/app/(app)/actions";
import { moveManyToSpaceAction } from "@/app/(app)/p/[id]/move/actions";
import { BulkScope } from "@/components/bulk/Bulk";
import { orToast } from "@/components/settings/saved";
import { MoveWithinDialog } from "./MoveWithin";
import { placesOf } from "./move-places";
import type { SpaceTreeNode } from "./SpaceTree";

/** What a space's list may do to its picked pages: the edit right's actions, and where they may move. */
export interface PagesBulkOptions {
  /** The space the list is of: where a row's "New page inside" makes its page. */
  spaceId: string;
  /** How long the trash keeps a page (`TRASH_DAYS`). */
  trashDays: number;
  /** The other spaces this person may add pages to, grouped as the move screen groups them; a client's says who can open a page there. */
  moveTo: Array<{ id: string; name: string; group: string; audience: string | null }>;
}

const pages = (n: number) => (n === 1 ? "1 page" : `${n} pages`);

/**
 * A space's page list's pick (den canon v9, 7.5): Move to the trash, with one Undo for the batch, as the page's own
 * Move to trash offers for one (PageControls.tsx), Move within this space (into a folder, or to the top), and Move to
 * another space, as the page's move screen does it for one. A page inside a picked page goes with it, so each action
 * sends only the top of the pick. Without `options` (no edit right, a mirror, a folder's page) it is the plain card.
 */
export function PagesBulk({ options, ...props }: { options?: PagesBulkOptions; nodes: readonly SpaceTreeNode[]; eligible: readonly string[]; spaceName: string; className: string; children: ReactNode }) {
  return options ? <Picking options={options} {...props} /> : <div className={props.className}>{props.children}</div>;
}

function Picking({ options, nodes, eligible, spaceName, className, children }: { options: PagesBulkOptions; nodes: readonly SpaceTreeNode[]; eligible: readonly string[]; spaceName: string; className: string; children: ReactNode }) {
  const router = useRouter();
  const confirm = useConfirm();
  const selection = useBulkSelect(eligible);
  const [moving, setMoving] = useState(false);
  const [placing, setPlacing] = useState<string[] | null>(null);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // Whether any page above `id` is one of `among`.
  const below = (id: string, among: (id: string) => boolean) => {
    for (let p = byId.get(id)?.parentId; p; p = byId.get(p)?.parentId) if (among(p)) return true;
    return false;
  };
  // The top of the pick: a page with no picked page above it.
  const tops = () => [...selection.picked].filter((id) => !below(id, selection.has));
  // How many pages sit under these, at any depth.
  const under = (ids: string[]) => {
    const roots = new Set(ids);
    return nodes.filter((n) => below(n.id, (p) => roots.has(p))).length;
  };
  const title = (ids: string[]) => (ids.length === 1 ? byId.get(ids[0]!)?.title : undefined);

  const trash = async () => {
    const done = await trashPagesAction(tops());
    if (!done.done?.length) throw new Error(done.error ?? "Could not move the pages to the trash.");
    const ids = done.done;
    const inside = under(ids);
    selection.clear();
    router.refresh();
    toast(title(ids) ? `${title(ids)} is in the trash.` : `${pages(ids.length)} are in the trash.`, {
      description: [
        inside ? `The ${pages(inside)} inside ${ids.length === 1 ? "it" : "them"} went too.` : "",
        done.failed ? `${pages(done.failed)} could not go: ${done.error}` : "",
        `The space's trash keeps ${ids.length + inside === 1 ? "it" : "them"} for ${options.trashDays} days.`,
      ].filter(Boolean).join(" "),
      duration: 8000,
      action: {
        label: "Undo",
        onClick: () =>
          void orToast("Could not undo it.", async () => {
            const back = await restorePagesAction(ids);
            if (back.error) toast(back.error, { tone: "danger" });
            else if (back.notice) toast(back.notice, { tone: "info" });
            router.refresh();
          }),
      },
    });
  };

  const move = async (form: FormData) => {
    const to = options.moveTo.find((s) => s.id === form.get("spaceId"));
    if (!to) return;
    // Into another party's space (a client's), the move asks first and names who can open them there, as the move
    // screen does for one page (den gate G6).
    const n = tops();
    if (to.audience && !(await confirm({ title: n.length === 1 ? `Move ${title(n)} into ${to.name}?` : `Move ${pages(n.length)} into ${to.name}?`, message: to.audience.replace(" it there", n.length === 1 ? " it there" : " them there"), confirmLabel: "Move", tone: "primary" }))) return;
    // Leaving the history behind deletes every earlier version for good, so it asks first (the box starts ticked).
    const withHistory = form.get("withHistory") === "on";
    if (!withHistory && !(await confirm({ title: "Delete their earlier versions for good?", message: `Only each page's latest version moves to ${to.name}. The earlier ones cannot be brought back.`, confirmLabel: "Move and delete them", tone: "danger" }))) return;
    let done: Awaited<ReturnType<typeof moveManyToSpaceAction>>;
    try {
      done = await moveManyToSpaceAction(tops(), to.id, withHistory);
    } catch (err) {
      // Offline or a 500: the dialog stays open on what was chosen, to try again.
      return void toastError("Could not move the pages.", err);
    }
    setMoving(false);
    if (!done.done?.length) return void toast(done.error ?? "Could not move the pages.", { tone: "danger" });
    const ids = done.done;
    selection.clear();
    router.refresh();
    toast(title(ids) ? `${title(ids)} is in ${to.name}.` : `${pages(ids.length)} moved to ${to.name}.`, {
      tone: done.failed ? undefined : "success",
      description: done.failed ? `${pages(done.failed)} could not move: ${done.error}` : under(ids) ? `The ${pages(under(ids))} inside went with them.` : undefined,
    });
  };

  return (
    <BulkScope
      bar={false}
      className={className}
      selection={selection}
      label="Picked pages"
      actions={[
        { label: "Move within this space", onAction: () => setPlacing(tops()) },
        ...(options.moveTo.length ? [{ label: "Move to another space", onAction: () => setMoving(true) }] : []),
        { label: "Move to the trash", onAction: trash },
      ]}
    >
      {children}
      {placing && (
        <MoveWithinDialog
          pages={placing.map((id) => ({ id, title: byId.get(id)?.title ?? "" }))}
          current=""
          places={placesOf(nodes, placing, spaceName)}
          onMoved={() => selection.clear()}
          onClose={() => setPlacing(null)}
        />
      )}
      <Dialog open={moving} onOpenChange={setMoving}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>Move {pages(tops().length)} to another space</DialogTitle>
          <DialogDescription>
            With the pages inside them, to the top level of the space you choose. Shares outside this space are revoked, as a move of one page revokes them.
          </DialogDescription>
          <form
            className="lib-stack"
            // Not a form action: a confirm asked inside its transition would wait for the transition to end.
            onSubmit={(e) => {
              e.preventDefault();
              void move(new FormData(e.currentTarget));
            }}
          >
            <Field label="Move them to">
              <Select name="spaceId" required defaultValue="">
                <option value="" disabled>Choose a space</option>
                {[...new Set(options.moveTo.map((s) => s.group))].map((group) => (
                  <optgroup key={group} label={group}>
                    {options.moveTo.filter((s) => s.group === group).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </optgroup>
                ))}
              </Select>
            </Field>
            <label className="lib-pick">
              <input type="checkbox" name="withHistory" defaultChecked />
              <span>Bring their history</span>
            </label>
            <p className="fx-hint">Without it, only each page&apos;s latest version moves, and the earlier ones are deleted for good.</p>
            {/* A key is its space's name for a page (0047): it never travels to another space. Most pages have none, so
                it is said as a condition, in the words of the page's own Page key dialog. */}
            <p className="fx-hint">If one of them has a page key, the key stays in this space: a tool that saves by it will start a new page here.</p>
            <DialogFooter>
              <button type="submit" className="fx-btn fx-btn-primary">Move</button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </BulkScope>
  );
}
