"use client";

import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Menu, MenuContent, Popover, PopoverContent } from "@/packages/brand/react/Popover";

/**
 * A menu or popover whose machinery mounts only when it opens: a wide board draws dozens of them, and closed
 * roots were hydration work on every board paint. The panel anchors to the trigger, takes focus, and gives it
 * back on Escape.
 */
type Align = "start" | "center" | "end";

export function LazyMenu({ label, className, title, icon, children, align = "start", panelClass, onPointerDown, onPointerEnter, tabIndex }: {
  label: string; className: string; title?: string; icon: ReactNode; children: ReactNode; align?: Align; panelClass?: string;
  /** -1 keeps a trigger the grid already offers by its keys out of the tab order. */
  tabIndex?: number;
  onPointerDown?: (e: PointerEvent<HTMLButtonElement>) => void;
  /** A drag grip arms its drag as the pointer arrives (nothing is registered per row at mount). */
  onPointerEnter?: (e: PointerEvent<HTMLButtonElement>) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={ref} type="button" className={className} aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open} tabIndex={tabIndex}
        onPointerDown={onPointerDown} onPointerEnter={onPointerEnter} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}>
        {icon}
      </button>
      {open && (
        <Menu open onOpenChange={setOpen} anchorRef={ref}>
          <MenuContent align={align} className={panelClass}>{children}</MenuContent>
        </Menu>
      )}
    </>
  );
}

export function LazyPopover({ trigger, label, panelLabel, className, panelClass, align = "start", open: openProp, onOpenChange, active, children }: {
  trigger: ReactNode; label: string; panelLabel: string; className: string; panelClass?: string; align?: Align;
  open?: boolean; onOpenChange?: (o: boolean) => void; active?: boolean; children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const set = (o: boolean) => { setOwn(o); onOpenChange?.(o); };
  return (
    <>
      <button ref={ref} type="button" className={className} aria-label={label} aria-haspopup="dialog" aria-expanded={open} data-active={active || undefined}
        onClick={() => set(!open)}>{trigger}</button>
      {open && (
        <Popover open onOpenChange={set} anchorRef={ref}>
          <PopoverContent align={align} className={panelClass} aria-label={panelLabel}>{children}</PopoverContent>
        </Popover>
      )}
    </>
  );
}
