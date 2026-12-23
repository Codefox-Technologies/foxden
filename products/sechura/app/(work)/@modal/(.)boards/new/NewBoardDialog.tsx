"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, type ComponentProps } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/packages/brand/react/Dialog";
import { NewBoardForm } from "../../../boards/new/NewBoardForm";

/**
 * A soft navigation keeps a slot's last page when the new address doesn't match it, so the dialog watches the
 * address and draws nothing once it moves. A catch-all route would claim every address outside this group, the
 * client portal's among them.
 */
export function NewBoardDialog(props: ComponentProps<typeof NewBoardForm>) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(true);
  const close = () => {
    setOpen(false);
    router.back();
    // On a phone the opener sits in the rail's drawer, which has closed, so focus goes to the drawer's menu
    // button.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const at = document.activeElement as HTMLElement | null;
      if (at && at !== document.body && at.checkVisibility() && !at.closest("[inert]")) return;
      const menu = document.querySelector<HTMLElement>(".fx-topbar .fx-menu-btn");
      if (menu?.checkVisibility()) menu.focus();
    }));
  };
  if (pathname !== "/boards/new") return null;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent size="md" closeLabel="Close" className="sx-nb-dialog">
        <DialogTitle>New board</DialogTitle>
        <NewBoardForm {...props} onCancel={close} />
      </DialogContent>
    </Dialog>
  );
}
