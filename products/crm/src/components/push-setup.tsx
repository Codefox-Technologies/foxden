"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { buttonClass } from "@brand/react/controls";

/**
 * Silent web-push wiring: registers the service worker and, if the
 * user has already granted notification permission, keeps the push
 * subscription fresh. Permission is requested from Settings (never as
 * an unprompted popup). Degrades silently when push is unconfigured.
 */
export function PushSetup() {
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;

    const setup = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js");
        if (Notification.permission !== "granted") return;

        const res = await fetch("/api/push");
        const config = (await res.json()) as { enabled: boolean; publicKey?: string };
        if (!config.enabled || !config.publicKey) return;

        const existing = await registration.pushManager.getSubscription();
        const subscription =
          existing ??
          (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: config.publicKey,
          }));

        const saved = await fetch("/api/push", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(subscription.toJSON()),
        });
        // `fetch` resolves on 401 and 500 alike, so an unchecked POST made a
        // subscription the server never stored look exactly like a working one:
        // the browser holds a live subscription, `push_subscriptions` has no
        // row, and every reminder for this person is silently dropped. Most
        // often after a session expiry, which is when nobody is watching.
        if (!saved.ok) {
          console.warn(`[push] the server refused the subscription (${saved.status})`);
        }
      } catch {
        // Push is best-effort; never break the app over it.
      }
    };
    void setup();
  }, []);

  return null;
}

/**
 * Button used in Settings to request permission explicitly.
 *
 * It used to act only on `granted`. Dismissing the browser's bubble left the
 * page unchanged, and — because Chrome then resolves `requestPermission()` to
 * `denied` instantly and without a prompt — every later click was inert with no
 * feedback at all. A rep could press it daily, believe notifications were on,
 * and receive none of the morning digest or the 1h/15m/due-now reminders.
 *
 * So it reports the outcome. `denied` is the one that needs words rather than a
 * state change: the page cannot re-ask, only the browser's own site settings
 * can undo it.
 */
export function EnablePushButton() {
  const t = useTranslations("settings.workspace");
  const [state, setState] = useState<NotificationPermission | "unsupported" | null>(null);

  const enable = async () => {
    if (!("Notification" in window)) {
      setState("unsupported");
      return;
    }
    const permission = await Notification.requestPermission();
    setState(permission);
    if (permission === "granted") window.location.reload();
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={enable}
        className={buttonClass({ size: "sm" })}
      >
        {t("enablePush")}
      </button>
      {state === "denied" ? (
        <span role="alert" className="text-xs font-medium text-danger-600">
          {t("pushDenied")}
        </span>
      ) : state === "default" ? (
        <span role="status" className="text-xs text-muted-foreground">
          {t("pushDismissed")}
        </span>
      ) : state === "unsupported" ? (
        <span role="alert" className="text-xs text-muted-foreground">
          {t("pushUnsupported")}
        </span>
      ) : null}
    </div>
  );
}
