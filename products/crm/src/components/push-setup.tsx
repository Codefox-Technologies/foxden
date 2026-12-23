"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { buttonClass } from "@brand/react/controls";

/**
 * Registers the service worker and, if permission was already granted, keeps the push subscription fresh.
 * Permission is requested from Settings, never as an unprompted popup.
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
        // `fetch` resolves on 401 and 500 alike: an unchecked POST makes a subscription the server never stored
        // look like a working one, and every reminder is silently dropped.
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
 * Reports the outcome. `denied` needs words: Chrome then answers `requestPermission()` at once without a
 * prompt, and only the browser's own site settings can undo it.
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
