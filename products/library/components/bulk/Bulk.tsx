"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { modalOpen } from "@/packages/brand/react/keys";
import { isRedirect, toastError } from "@/packages/brand/react/toast-store";
import { BulkBar, BulkSelectionProvider, PickAll, PickBox, type BulkBarAction, type BulkSelection } from "@/packages/brand/react/Selection";

/**
 * Bulk select on a Library list (den canon v9, 7.5; H7), over the library's Selection parts: a box over each row's
 * leading tile (shown on hover, on focus, and on every row while anything is picked), select-all in the header, and
 * the bulk bar in the toolbar's place while anything is picked. Space toggles a focused box (it is a native checkbox),
 * Shift extends a range, and Escape inside the list clears the pick (the library's parts leave Escape to the
 * product). Each list (PageList, RoomsBulk, SpacesBulk) builds its own actions from the single ones it already has.
 */

interface Bulk {
  selection: BulkSelection;
  actions: readonly BulkBarAction[];
  label: string;
  note?: ReactNode;
}
const BulkContext = createContext<Bulk | null>(null);

function Bar() {
  const bulk = useContext(BulkContext)!;
  const { selection } = bulk;
  return <BulkBar count={selection.count} total={selection.total} note={bulk.note} onClear={selection.clear} actions={bulk.actions} aria-label={bulk.label} />;
}

/**
 * The list's card with its pick: the bar first, in the toolbar's place (the toolbar is hidden while anything is
 * picked, den-v9.css), unless the toolbar is drawn inside a `Table`, where `BulkToolbar` takes its place.
 */
export function BulkScope({ selection, actions: given, label, note, bar = true, className, children }: Bulk & { bar?: boolean; className?: string; children: ReactNode }) {
  const actions = useMemo(() => given.map(toasting), [given]);
  return (
    <div
      className={`lib-bulk${className ? ` ${className}` : ""}`}
      data-picking={selection.count > 0 || undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !selection.count || e.defaultPrevented || modalOpen()) return;
        const field = e.target instanceof HTMLElement && e.target.matches("input:not([type=checkbox]), textarea, select, [contenteditable='true']");
        if (field) return;
        e.preventDefault();
        selection.clear();
      }}
    >
      <BulkSelectionProvider selection={selection}>
        <BulkContext.Provider value={{ selection, actions, label, note }}>
          {bar && <Bar />}
          {children}
        </BulkContext.Provider>
      </BulkSelectionProvider>
    </div>
  );
}

/**
 * An action that throws (its refusal, or offline, a 500) says so in a toast as well as in the bar's own line, which
 * sits beside the buttons and may be out of the person's eye. The error goes on to the bar, which still shows it.
 */
export function toasting(action: BulkBarAction): BulkBarAction {
  return {
    ...action,
    onAction: async () => {
      try {
        await action.onAction();
      } catch (err) {
        if (!isRedirect(err)) toastError(`Could not ${action.label.charAt(0).toLowerCase()}${action.label.slice(1)}.`, err);
        throw err;
      }
    },
  };
}

/** A `Table`'s toolbar, which the bar replaces while anything is picked (kept mounted, so a typed search stays); outside a pick, the toolbar alone. */
export function BulkToolbar({ children }: { children: ReactNode }) {
  const bulk = useContext(BulkContext);
  if (!bulk) return <>{children}</>;
  return (
    <>
      <Bar />
      <div className="lib-bulk-toolbar" hidden={bulk.selection.count > 0}>
        {children}
      </div>
    </>
  );
}

/** The header's select-all, when the list has anything to pick. */
export function BulkPickAll({ label }: { label: string }) {
  const bulk = useContext(BulkContext);
  return bulk && bulk.selection.total > 0 ? <PickAll aria-label={label} /> : null;
}

/** A row's box, over its leading tile (or on its own, `solo`, where the row has none); nothing for a row it cannot take. */
export function BulkPick({ id, name, solo = false }: { id: string; name: string; solo?: boolean }) {
  const bulk = useContext(BulkContext);
  // On its own, a row it cannot take keeps the box's room, so the names still line up.
  if (!bulk?.selection.eligible(id)) return solo && bulk?.selection.total ? <span className="lib-pick-solo" /> : null;
  const box = <PickBox id={id} aria-label={`Select ${name}`} />;
  return solo ? <span className="lib-pick-solo">{box}</span> : box;
}
