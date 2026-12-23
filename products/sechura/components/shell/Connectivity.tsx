"use client";

import { useEffect, useState } from "react";
import { Banner } from "@/packages/brand/react/Notice";

export function Connectivity() {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const sync = () => setOffline(!navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    if ("serviceWorker" in navigator && window.isSecureContext && process.env.NODE_ENV === "production") {
      void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  useEffect(() => {
    if (!offline) return;
    // Keep the loaded page readable, including dialogs mounted outside the shell.
    // New editors can appear while disconnected. Restore only controls we disabled.
    const disabled = new Set<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>();
    function lock() {
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(
        "input:enabled,textarea:enabled,select:enabled,button:enabled:not([aria-label='Close'])",
      ).forEach((el) => { el.disabled = true; disabled.add(el); });
    }
    const block = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    const observer = new MutationObserver(lock);
    observer.observe(document.body, { childList: true, subtree: true });
    lock();
    const events = ["submit", "beforeinput", "drop", "paste", "cut", "keydown"];
    const guard = (e: Event) => {
      if (e instanceof KeyboardEvent && (["Tab", "Escape", "ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(e.key) || e.metaKey || e.ctrlKey)) return;
      block(e);
    };
    for (const event of events) document.addEventListener(event, guard, true);
    return () => {
      observer.disconnect();
      for (const el of disabled) el.disabled = false;
      for (const event of events) document.removeEventListener(event, guard, true);
    };
  }, [offline]);
  return offline ? <Banner className="sx-offline" tone="warning">You’re offline. Reconnect to make changes. Nothing will be queued.</Banner> : null;
}
