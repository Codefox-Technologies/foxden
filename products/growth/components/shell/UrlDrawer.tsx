"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";

/** Open while the address names it, so a link opens it; Close returns to `closeHref`. */
export function UrlDrawer({ title, subtitle, closeHref, children }: { title: string; subtitle?: ReactNode; closeHref: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Drawer open onClose={() => router.replace(closeHref, { scroll: false })} size="lg" aria-label={title}>
      <DrawerHeader title={title} subtitle={subtitle} />
      <div className="growth-stack growth-url-drawer">{children}</div>
    </Drawer>
  );
}
