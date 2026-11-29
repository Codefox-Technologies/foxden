"use client";

import { useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { GripVertical, MoreHorizontal, MoveDiagonal2, Pencil, Plus, Trash2, X } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { buttonClass, IconButton } from "@brand/react/controls";
import { useKeydown } from "@brand/react/use-keydown";
import { cx } from "@/components/ui";
import { SIZE_WIDTH, SIZES, sizeOf, snapWidth, type Width } from "@/modules/dashboards/spec";
import type { useSortable } from "./sortable";

/**
 * One edit mode for the pages made of cards, the Overview and every Reports
 * dashboard (Corwin: "go to a page, press an edit button and drag and
 * drop stuff"). Three pieces, each page drawing its own cards with them:
 *
 * - `EditBar`, the slim bar stuck to the top: Editing, who it is for (an
 *   admin's choice, when the page has one), Cancel and Done. Escape cancels.
 * - `EditCard`, one card: a band above it with a drag handle, its name, a ⋯
 *   with the page's Change and Rename and, last and in red, Remove card, and
 *   a ✕ that does the same, and a corner that resizes it to the grid's
 *   widths. Arrow keys on the handle move it.
 * - `AddCardTile`, the last place in the grid, which opens the gallery.
 */

export type EditScope = "me" | "everyone";

/** The one name for taking a card off the page, on the ⋯, the ✕ and the toast ("… removed"). */
const REMOVE = "Remove card";

const SIZE_NAMES = { small: "Small", medium: "Medium", large: "Large", full: "Full width" } as const;

export function EditBar({
  what,
  scope,
  onCancel,
  onDone,
  pending = false,
  status,
  children,
}: {
  /** What is being edited: "your Overview", "Sales activity". */
  what: string;
  /** Who Done saves it for; only offered to an admin, and only where the page has a team version. */
  scope?: { value: EditScope; onChange: (next: EditScope) => void; hint?: string } | null;
  onCancel: () => void;
  onDone: () => void;
  pending?: boolean;
  /**
   * A saving, saved or refused line, read out as it changes; with `onRetry` a
   * refusal offers Retry (Corwin: a quiet save state, never a silent failure).
   */
  status?: { saving?: boolean; error?: string; saved?: string; onRetry?: () => void };
  /** The page's own extra controls (a dashboard's Keep these filters). */
  children?: ReactNode;
}) {
  // Escape cancels, unless a menu, a dialog or a field being typed in has it first.
  useKeydown((event) => {
    if (event.key !== "Escape" || event.defaultPrevented || pending) return;
    // A side panel (the Overview's Configure) takes its own Escape first.
    if (document.querySelector(".fx-popover:not([data-leaving]), [data-edit-panel]")) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable]")) return;
    onCancel();
  });
  return (
    <div
      role="region"
      aria-label={`Editing ${what}`}
      data-edit-bar=""
      // A card dragged up to it scrolls the page, as at the window's top edge.
      data-sort-edge=""
      // Under the phone's top bar, which is fixed over the page below 900px.
      className="sticky top-[calc(var(--fx-topbar-h)+0.5rem)] z-30 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-accent-300 bg-accent-50 px-3 py-2 shadow-sm min-[900px]:top-2 v9:border-[var(--fx-line)] v9:bg-[var(--fx-panel)]"
    >
      <p className="min-w-0 text-sm">
        <span className="font-semibold">Editing</span> <span className="text-muted-foreground">{what}</span>
      </p>
      {scope ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Save for</span>
          <div role="group" aria-label="Save for" className="inline-flex gap-0.5 rounded-lg bg-card p-0.5 shadow-xs">
            {(["me", "everyone"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={scope.value === value}
                disabled={pending}
                onClick={() => scope.onChange(value)}
                className="fx-press rounded-md px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground aria-pressed:bg-[var(--fx-accent-fill)] aria-pressed:text-[var(--fx-accent-fill-ink)] v9:aria-pressed:bg-[var(--fx-pressed-ground)] v9:aria-pressed:text-[var(--fx-ink)] v9:aria-pressed:shadow-[inset_0_0_0_1px_var(--fx-pressed-edge)]"
              >
                {value === "me" ? "Just me" : "Everyone"}
              </button>
            ))}
          </div>
          {scope.hint ? <span className="hidden text-xs text-muted-foreground xl:inline">{scope.hint}</span> : null}
        </div>
      ) : null}
      <p aria-live="polite" className="min-w-0 flex-1 truncate text-xs">
        {status?.saving ? (
          <span className="text-muted-foreground">Saving…</span>
        ) : status?.error ? (
          <span role="alert" className="text-danger-600" title={status.error}>
            {status.onRetry ? (
              <>
                Couldn't save.{" "}
                <button type="button" className="font-semibold underline underline-offset-2" disabled={pending} onClick={status.onRetry}>
                  Retry
                </button>{" "}
              </>
            ) : null}
            {status.error}
          </span>
        ) : status?.saved && !pending ? (
          <span className="text-success-600">{status.saved}</span>
        ) : null}
      </p>
      {/* A phone: one row, the page's own controls taking the room left of Cancel and Done (and wrapping inside it), never Done alone on a line. */}
      <div className="flex flex-wrap items-center gap-2 max-sm:w-full max-sm:flex-nowrap max-sm:justify-end">
        {children ? <div className="contents max-sm:flex max-sm:min-w-0 max-sm:flex-1 max-sm:flex-wrap max-sm:gap-2">{children}</div> : null}
        <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} disabled={pending} onClick={onCancel} aria-keyshortcuts="Escape">
          Cancel
        </button>
        <button type="button" className={buttonClass({ variant: "primary", size: "sm" })} disabled={pending} onClick={onDone}>
          {pending ? "Saving…" : "Done"}
        </button>
      </div>
    </div>
  );
}

export type CardAction = { label: string; onSelect: () => void; disabled?: boolean; icon?: ReactNode };

/**
 * One card of a page in edit mode. Outside edit mode it is only the grid cell.
 * `width`, when given, adds the resize corner and Narrower/Wider to the ⋯
 * (the keyboard's way to resize); a card without one keeps its width.
 * `onRename` adds Rename, which edits the name where the title is. The ⋯
 * ends with Remove card, the ✕'s action under the ✕'s name (Corwin:
 * "there is no delete", the lone ✕ was easy to miss).
 */
export function EditCard({
  id,
  name,
  editing,
  sort,
  span,
  width,
  onWidth,
  actions = [],
  onRename,
  onRemove,
  disabled = false,
  className,
  children,
}: {
  id: string;
  name: string;
  editing: boolean;
  sort: ReturnType<typeof useSortable<string>>;
  /** The grid cell's classes for a width (the page spells its own spans out, for Tailwind). */
  span: (width?: Width) => string;
  width?: Width;
  onWidth?: (width: Width) => void;
  actions?: CardAction[];
  onRename?: (name: string) => void;
  onRemove: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [live, setLive] = useState<Width | null>(null);
  const [renaming, setRenaming] = useState(false);
  const shownWidth = live ?? width;

  /** Drag the corner: the width under the pointer, snapped to a size, drawn as it goes and saved on release. */
  const startResize = (event: ReactPointerEvent<HTMLElement>) => {
    const cell = event.currentTarget.closest<HTMLElement>("[data-sort-key]");
    const grid = cell?.parentElement;
    if (event.button !== 0 || !grid || !cell || width === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const column = (grid.getBoundingClientRect().width + gap) / 12;
    const left = cell.getBoundingClientRect().left;
    let w: Width = width;
    const controller = new AbortController();
    const end = (commit: boolean) => () => {
      controller.abort();
      setLive(null);
      if (commit && w !== width) onWidth?.(w);
    };
    window.addEventListener("pointermove", (e) => setLive((w = snapWidth((e.clientX - left + gap) / column))), { signal: controller.signal });
    window.addEventListener("pointerup", end(true), { signal: controller.signal });
    window.addEventListener("pointercancel", end(false), { signal: controller.signal });
  };

  const sizeStep = (by: -1 | 1) => {
    const sizes = SIZES.map((size) => SIZE_WIDTH[size]);
    const at = sizes.indexOf(SIZE_WIDTH[sizeOf(width ?? 12)]);
    return sizes[at + by];
  };
  const rename = (value: string) => {
    setRenaming(false);
    const next = value.trim().slice(0, 80);
    if (next && next !== name) onRename?.(next);
  };
  const narrower = width !== undefined ? sizeStep(-1) : undefined;
  const wider = width !== undefined ? sizeStep(1) : undefined;
  const menu: CardAction[] = [
    ...actions,
    ...(onRename ? [{ label: "Rename", icon: <Pencil className="size-4" aria-hidden />, onSelect: () => setRenaming(true) }] : []),
    ...(onWidth && narrower ? [{ label: `Narrower (${SIZE_NAMES[sizeOf(narrower)]})`, onSelect: () => onWidth(narrower) }] : []),
    ...(onWidth && wider ? [{ label: `Wider (${SIZE_NAMES[sizeOf(wider)]})`, onSelect: () => onWidth(wider) }] : []),
  ];

  const dragging = sort.item(id)["data-dragging"] !== undefined;

  return (
    <div
      {...sort.item(id)}
      data-edit-card={editing ? id : undefined}
      className={cx(
        "relative min-w-0",
        span(shownWidth),
        // In edit mode the card's controls sit in a band of their own above it, so they
        // never cover what the card shows, and the card stays live: its links, tabs and
        // pencils still work (Corwin: "the clicks can't be clicked"). Hover and focus
        // only colour the outline, which takes no room (Corwin: "the hover is like resized").
        editing &&
          "rounded-2xl pt-10 pointer-coarse:pt-12 outline-2 outline-offset-4 outline-dashed outline-[var(--fx-accent)]/35 transition-[outline-color] duration-150 hover:outline-[var(--fx-accent)]/70 has-[:focus-visible]:outline-[var(--fx-accent)]",
        live !== null && "outline-solid outline-[var(--fx-accent)]",
        className,
      )}
    >
      {editing ? (
        <>
          <div data-edit-chrome="" className="absolute inset-x-0 top-0 z-20 flex h-8 items-center gap-1 pointer-coarse:h-10">
            <IconButton
              type="button"
              aria-label={`Move ${name}`}
              title="Drag, or use the arrow keys"
              disabled={disabled}
              className="size-8 shrink-0 cursor-grab touch-none text-muted-foreground hover:text-foreground pointer-coarse:size-10"
              {...sort.grip(id)}
            >
              <GripVertical aria-hidden className="size-4" />
            </IconButton>
            <span aria-hidden className="min-w-0 flex-1 truncate text-xs font-semibold text-muted-foreground">{name}</span>
            <Menu>
              <MenuTrigger data-card-menu="" className="fx-btn fx-btn-ghost fx-btn-icon size-8 shrink-0 pointer-coarse:size-10" aria-label={`Actions for ${name}`} disabled={disabled}>
                <MoreHorizontal aria-hidden className="size-4" />
              </MenuTrigger>
              <MenuContent align="end" aria-label={name} className="w-64">
                {menu.map((item) => (
                  <MenuItem key={item.label} disabled={item.disabled} onSelect={item.onSelect}>
                    {item.icon}
                    {item.label}
                  </MenuItem>
                ))}
                {menu.length > 0 ? <div role="separator" className="fx-menu-sep" /> : null}
                <MenuItem tone="danger" onSelect={onRemove}>
                  <Trash2 className="size-4" aria-hidden />
                  {REMOVE}
                </MenuItem>
              </MenuContent>
            </Menu>
            <IconButton type="button" aria-label={`${REMOVE} ${name}`} title={REMOVE} disabled={disabled} className="size-8 shrink-0 text-muted-foreground hover:text-danger-700 pointer-coarse:size-10" onClick={onRemove}>
              <X aria-hidden className="size-4" />
            </IconButton>
          </div>
          {renaming ? (
            <input
              autoFocus
              defaultValue={name}
              maxLength={80}
              aria-label={`Name of ${name}`}
              className="fx-input fx-input-sm absolute top-0 left-9 z-30 w-[min(20rem,calc(100%-6rem))] shadow-sm"
              onBlur={(event) => rename(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") rename(event.currentTarget.value);
                if (event.key === "Escape") {
                  event.preventDefault();
                  setRenaming(false);
                }
              }}
            />
          ) : null}
          {width !== undefined && onWidth ? (
            <span
              aria-hidden
              title="Drag to resize"
              onPointerDown={startResize}
              className="absolute -right-3 -bottom-3 z-20 hidden size-6 cursor-nwse-resize touch-none items-center justify-center rounded-md pointer-coarse:size-9 border border-border bg-card text-muted-foreground shadow-sm hover:text-foreground lg:flex"
            >
              <MoveDiagonal2 className="size-3.5" />
              {live !== null ? (
                <span className="absolute right-7 bottom-0 rounded-md bg-[var(--fx-accent-fill)] px-2 py-1 text-xs font-semibold whitespace-nowrap text-[var(--fx-accent-fill-ink)] shadow-sm v9:bg-[var(--fx-ink)] v9:text-[var(--fx-surface)]">
                  {SIZE_NAMES[sizeOf(live)]}
                </span>
              ) : null}
            </span>
          ) : null}
          {/* Where the card lands while it is dragged: its new place, marked, under the pointer's hand. */}
          {dragging ? (
            <div data-drop-indicator="" aria-hidden className="absolute inset-0 z-10 grid place-items-center rounded-2xl border-2 border-dashed border-[var(--fx-accent)] bg-[var(--fx-accent-soft)] text-sm font-semibold text-[var(--fx-accent-ink)]">
              {name} lands here
            </div>
          ) : null}
        </>
      ) : null}
      {children}
    </div>
  );
}

/** The last place in the grid while editing: Add a card. */
export function AddCardTile({ onAdd, disabled = false, label = "Add a card", className }: { onAdd: () => void; disabled?: boolean; label?: string; className?: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onAdd}
      data-add-card=""
      className={cx(
        "flex min-h-32 flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-accent-300 text-sm font-semibold text-accent-700 hover:bg-[var(--fx-hover,var(--fx-accent-soft))] disabled:opacity-50",
        className,
      )}
    >
      <Plus aria-hidden className="size-5" />
      {label}
    </button>
  );
}
