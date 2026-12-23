"use client";

import { useCallback, useEffect, useState } from "react";
import { desktopNoticesWanted, onDesktopNoticesChange, setDesktopNoticesWanted } from "./desktop-notice-pref.ts";

/**
 * The browser's own Notification API. Not push: a notice is delivered by a tab of the product already open.
 * Chrome grants permission only from a user gesture, so ask from a trigger (`askForDesktopPermission`) or on the
 * first click or key press (`askOnFirstGesture`). Whether the person wants them is their choice per browser
 * (`desktopNoticesWanted`, read at fire time): on until they turn it off.
 */

/** The browser's three answers, plus "unsupported" where the API is absent. */
export type DesktopPermission = NotificationPermission | "unsupported";

/** The permission as it stands, without throwing on a server or an old browser. */
export function desktopPermission(): DesktopPermission {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

/** Resolves with the answer, which may be "unsupported". Safe to call again: the browser ignores a repeat. */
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

/** Returns the listener cleanup, for a useEffect. */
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
 * Says whether it went. The `tag` makes the browser replace repeats rather than stack them. A click focuses the
 * tab, hands over to the product's routing and closes the toast.
 */
export function fireDesktopNotice(notice: DesktopNotice, onOpen?: () => void): boolean {
  return openDesktopNotice(notice, onOpen) !== null;
}

/** What a notice says. `requireInteraction` holds it on screen until the person acts, where the system allows (a ringing call). */
export type DesktopNotice = { title: string; body?: string; tag?: string; icon?: string; requireInteraction?: boolean };

/** For a caller that must take the notice down itself: the notice to `close()`, or null when none was shown. */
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
 * Re-read on the Permissions API's status `change` event (browsers never fire "permissionchange" on document) and
 * on any answer to `askForDesktopPermission`. A browser without that API learns only from the ask.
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
