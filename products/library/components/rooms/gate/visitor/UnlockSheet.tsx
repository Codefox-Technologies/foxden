"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import g from "../gate.module.css";

/**
 * The sheet over a shut item (the rooms redesign §2): its button opens the step the visitor is on in the den
 * library's Drawer, over the item they chose, so they never leave it. The button is a link to the gate's own
 * page (`/r/<t>/gate`) first, so it works with no script; the drawer is what script makes of it. It opens by
 * itself when the gate sent them back for their next step (`defaultOpen`), and Escape closes it, as every
 * drawer, giving the focus back to the button.
 */
export function UnlockSheet({ href, label, title, subtitle, defaultOpen = false, className, children }: { href: string; label: string; title: string; subtitle?: string; defaultOpen?: boolean; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const show = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    // Closed by hand, it stays closed: the address no longer asks for it.
    const url = new URL(window.location.href);
    if (url.searchParams.has("sheet")) {
      url.searchParams.delete("sheet");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    }
  };
  return (
    <>
      <a className={className} href={href} onClick={show} aria-haspopup="dialog">
        {label}
      </a>
      <Drawer open={open} onClose={close} size="lg">
        <DrawerHeader title={title} subtitle={subtitle} closeLabel="Close" />
        <div className={g.sheetBody}>{children}</div>
      </Drawer>
    </>
  );
}
