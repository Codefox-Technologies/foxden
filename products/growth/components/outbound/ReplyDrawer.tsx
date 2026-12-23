"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
// Its body wears outreach's message text: the Inbox loads no other outreach stylesheet.
import "./outbound.css";

export function ReplyDrawer({ title, subtitle, closeHref, children }: { title: string; subtitle?: string; closeHref: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Drawer
      open
      onClose={() => {
        router.push(closeHref);
        router.refresh();
      }}
    >
      <DrawerHeader title={title} subtitle={subtitle} />
      <div className="growth-stack growth-sheet-body">{children}</div>
    </Drawer>
  );
}
