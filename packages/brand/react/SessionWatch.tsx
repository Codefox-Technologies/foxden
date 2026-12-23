"use client";

import { useEffect } from "react";
import { safeSignInPath, sessionCheckDue } from "./session-watch-state";

/**
 * Sign-out reaches a tab that was in the background (suite sign-out): when the tab becomes visible or
 * the window takes focus, ask the product's `/api/auth/session` (`sessionStateResponse`); a 401 sends the tab to the
 * signed-out page it names. No timer: one request per return to the tab, at most one every few seconds, and any
 * other answer (a network error, a 5xx, a product without the route) leaves the page alone.
 */
export function SessionWatch({ endpoint = "/api/auth/session" }: {
  /** The product's session check, answered by `sessionStateResponse`; every product serves it at the default. */
  endpoint?: string;
}) {
  useEffect(() => {
    let last = 0;
    let live = true;
    const check = async () => {
      const now = Date.now();
      if (!sessionCheckDue(now, last, document.visibilityState === "hidden")) return;
      last = now;
      try {
        const res = await fetch(endpoint, { credentials: "same-origin", cache: "no-store", redirect: "manual" });
        if (!live || res.status !== 401) return;
        const body = (await res.json().catch(() => null)) as { signIn?: unknown } | null;
        const to = safeSignInPath(body?.signIn);
        if (!to || location.pathname === to.split("?")[0]) return;
        // Signing in again comes back to this page, as every sign-in page reads `next`.
        location.assign(`${to}${to.includes("?") ? "&" : "?"}next=${encodeURIComponent(location.pathname + location.search)}`);
      } catch {
        // Offline or the server restarting: nothing to say about the session.
      }
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [endpoint]);
  return null;
}
