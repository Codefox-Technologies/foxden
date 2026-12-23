"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/packages/brand/react/Dialog";

/**
 * The browser asks when the tab closes or reloads; ours asks on a click of a link inside Swift, which
 * the browser does not see as leaving. `what` is the thing being written ("page", "email", "post").
 */
export function useLeaveGuard(dirty: boolean, what: string): void {
  const confirm = useConfirm();
  const router = useRouter();
  useEffect(() => {
    if (!dirty) return;
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    const away = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const to = new URL(link.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      void confirm({ title: "Leave without saving?", message: `Your changes to this ${what} are not saved. Leave, and they are lost.`, confirmLabel: "Leave", cancelLabel: "Stay", tone: "danger" }).then((ok) => {
        if (ok) {
          window.removeEventListener("beforeunload", stay);
          router.push(`${to.pathname}${to.search}${to.hash}`);
        }
      });
    };
    window.addEventListener("beforeunload", stay);
    document.addEventListener("click", away, true);
    return () => {
      window.removeEventListener("beforeunload", stay);
      document.removeEventListener("click", away, true);
    };
  }, [dirty, what, confirm, router]);
}
