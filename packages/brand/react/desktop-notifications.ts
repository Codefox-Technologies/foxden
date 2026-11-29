"use client";

import { useCallback, useEffect, useState } from "react";
import { desktopNoticesWanted, onDesktopNoticesChange, setDesktopNoticesWanted } from "./desktop-notice-pref.ts";

/**
 * The suite's one desktop-notification voice (the browser's own Notification
 * API, which Chrome and Edge show as native toasts). Arctic wrote this first
 * for its bot alerts, always-on with no setting; it moved here so every
 * product's bell can speak the same way.
 *
 * What it is not: push. A notification is delivered by a tab of the product
 * that is already open (the bell's poll notices the change), so a browser
 * with no tab of the product open gets nothing. Web push, which reaches a
 * closed browser, is Fennec's own (`/api/push`), not this.
 *
 * Chrome grants permission only from a user gesture, so a product either asks
 * from its own trigger (`askForDesktopPermission` from the settings dialog's
 * switch) or on the viewer's first click or key press (`askOnFirstGesture`,
 * once, Arctic's pattern). A viewer who blocks it gets nothing and unblocks
 * it from the address bar; `useDesktopPermission` hears that (and a grant) and the
 * settings dialog's Desktop row redraws.
 *
 * Whether the person wants them from this product is their choice, kept per
 * browser beside the permission it governs (`useDesktopNoticePref`, read at
 * fire time by `desktopNoticesWanted`): on until they turn the row off.
 */

/** The browser's three answers, plus "unsupported" where the API is absent. */
export type DesktopPermission = NotificationPermission | "unsupported";

/** The permission as it stands, without throwing on a server or an old browser. */
export function desktopPermission(): DesktopPermission {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

/**
 * Ask for permission, once; resolves with the answer (which may be "denied"
 * forever after, or "unsupported"). Safe to call when already asked: the
 * browser ignores a repeat.
 */
export async function askForDesktopPermission(): Promise<DesktopPermission> {
  if (desktopPermission() === "unsupported") return "unsupported";
  try {
    await Notification.requestPermission();
  } catch {
    /* a browser that wants a callback answers through the return of permission() */
  }
  const answer = desktopPermission();
  for (const listen of [...permissionListeners]) listen(answer);
  return answer;
}

/** Every mounted `useDesktopPermission` hears an answer to `askForDesktopPermission`, whichever hook's trigger asked. */
const permissionListeners = new Set<(permission: DesktopPermission) => void>();

/**
 * Ask on the viewer's first click or key press, once. Returns the listener
 * cleanup, so it drops straight into a useEffect.
 */
export function askOnFirstGesture(): () => void {
  if (desktopPermission() !== "default") return () => {};
  const events = ["pointerdown", "keydown"] as const;
  const ask = () => {
    remove();
    if (desktopPermission() === "default") void askForDesktopPermission();
  };
  const remove = () => events.forEach((e) => window.removeEventListener(e, ask, true));
  events.forEach((e) => window.addEventListener(e, ask, true));
  return remove;
}

/**
 * Show one notification, and say whether it went. The `tag` makes the browser
 * replace rather than stack repeats of the same thing; a click focuses the
 * tab and hands over to the product's own routing, then closes the toast.
 */
export function fireDesktopNotice(notice: DesktopNotice, onOpen?: () => void): boolean {
  return openDesktopNotice(notice, onOpen) !== null;
}

/** What a notice says. `requireInteraction` holds it on screen until the person acts, where the system allows (a ringing call). */
export type DesktopNotice = { title: string; body?: string; tag?: string; icon?: string; requireInteraction?: boolean };

/**
 * `fireDesktopNotice` for a caller that must take the notice down itself (a call offer that was answered elsewhere):
 * the notice to `close()`, or null when none was shown.
 */
export function openDesktopNotice(notice: DesktopNotice, onOpen?: () => void): Notification | null {
  if (desktopPermission() !== "granted") return null;
  try {
    const n = new Notification(notice.title, {
      body: notice.body,
      tag: notice.tag,
      icon: notice.icon ?? "/favicon.png",
      requireInteraction: notice.requireInteraction,
    });
    n.onclick = () => {
      window.focus();
      onOpen?.();
      n.close();
    };
    return n;
  } catch {
    /* some platforms only allow notifications from a service worker */
    return null;
  }
}

/**
 * The permission, re-read whenever the browser reports it changed (including from its own site menu): the
 * Permissions API's status `change` event (browsers never fire a "permissionchange" on document), and the answer
 * to `askForDesktopPermission` wherever it was asked. A browser without the Permissions API, or one that rejects
 * the query, still learns from the ask.
 */
export function useDesktopPermission(): DesktopPermission {
  const [permission, setPermission] = useState<DesktopPermission>("default");
  useEffect(() => {
    setPermission(desktopPermission());
    const read = () => setPermission(desktopPermission());
    permissionListeners.add(setPermission);
    let status: PermissionStatus | undefined;
    let gone = false;
    try {
      void navigator.permissions
        ?.query({ name: "notifications" })
        .then((s) => {
          if (gone) return;
          status = s;
          s.addEventListener("change", read);
          read();
        })
        .catch(() => {});
    } catch {
      /* no Permissions API: the ask above is the only signal */
    }
    return () => {
      gone = true;
      permissionListeners.delete(setPermission);
      status?.removeEventListener("change", read);
    };
  }, []);
  return permission;
}

export { desktopNoticesWanted, onDesktopNoticesChange, setDesktopNoticesWanted };

export type DesktopNoticePref = {
  /** Whether this browser wants notices from this product. */
  enabled: boolean;
  /** Turns them on or off for this browser. */
  setEnabled: (on: boolean) => void;
};

/** The Desktop row's state: one choice per browser, the same one `desktopNoticesWanted` reads at fire time. */
export function useDesktopNoticePref(): DesktopNoticePref {
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    setEnabled(desktopNoticesWanted());
    return onDesktopNoticesChange(setEnabled);
  }, []);
  const turn = useCallback((on: boolean) => setDesktopNoticesWanted(on), []);
  return { enabled, setEnabled: turn };
}
