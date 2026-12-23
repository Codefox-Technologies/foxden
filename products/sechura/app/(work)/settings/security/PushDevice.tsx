"use client";

import { useEffect, useState } from "react";
import type { NotificationPrefsT, QuietHoursT } from "@/lib/core/preferences/keys";
import { browserZone } from "@/lib/core/reminders/presets";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { attempt } from "@/lib/ui/attempt";
import { setPreferenceAction } from "../preferences-actions";
import { deviceAction } from "./device-actions";

export function PushDevice({ publicKey, prefs }: { publicKey: string; prefs: NotificationPrefsT | null }) {
  const [quiet, setQuiet] = useState<QuietHoursT | undefined>(prefs?.quiet);
  async function save(next?: QuietHoursT) {
    const was = quiet;
    setQuiet(next);
    const r = await attempt(setPreferenceAction("notifications", { ...prefs, quiet: next }));
    if (!r.ok) { setQuiet(was); toast(r.error ?? "That didn't save.", { tone: "danger" }); return; }
    toast(next ? "Quiet hours saved." : "Quiet hours removed.", { tone: "success", duration: 3_000 });
  }
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(true);
  const [supported, setSupported] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!window.isSecureContext || !("Notification" in window) || !("PushManager" in window) || !("serviceWorker" in navigator)) return;
    setSupported(true);
    void (async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        const r = await deviceAction("read", sub.endpoint);
        if (!r.ok) throw new Error();
        setEnabled(!!r.data);
      }
    })().catch(() => setError("Could not check this browser’s settings.")).finally(() => setBusy(false));
  }, []);

  async function toggle() {
    setBusy(true);
    setError("");
    try {
      if (!enabled && await Notification.requestPermission() !== "granted") {
        return setError("Allow notifications in your browser settings to turn this on.");
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!enabled && !sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
      if (sub) {
        const result = await deviceAction(enabled ? "disable" : "enable", sub.endpoint);
        if (!result.ok) return setError(result.error ?? "Could not save your choice.");
        if (enabled) await sub.unsubscribe();
      }
      setEnabled(!enabled);
    } catch {
      setError("Could not change notifications. Check your connection and browser permissions.");
    } finally { setBusy(false); }
  }
  if (!supported) return null;
  return <section className="sx-pane sx-pane-form wl-form" aria-labelledby="device-title">
    <h2 className="sx-pane-title" id="device-title">Browser notifications</h2>
    <p className="sx-pane-note">Only the record title and board name appear on your lock screen.</p>
    <button className="fx-btn fx-btn-secondary" type="button" disabled={busy} onClick={() => void toggle()}>
      {enabled ? "Disable on this device" : "Enable on this device"}
    </button>
    {error && <p className="fx-error" role="alert">{error}</p>}
    <form className="wl-form" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const from = String(data.get("from")), to = String(data.get("to"));
      if (from === to) return setError("Choose different start and end times.");
      setError("");
      void save({ from, to, zone: browserZone() });
    }}>
      <h3>Quiet hours</h3>
      <p className="sx-pane-note">Pause browser notifications on all devices. The bell keeps collecting updates.</p>
      <div className="wl-row" key={JSON.stringify(quiet)}>
        <label>From<Input name="from" type="time" required defaultValue={quiet?.from ?? "22:00"} /></label>
        <label>Until<Input name="to" type="time" required defaultValue={quiet?.to ?? "07:00"} /></label>
        <button className="fx-btn fx-btn-secondary" type="submit">{quiet ? "Update" : "Set quiet hours"}</button>
        {quiet && <button className="fx-btn fx-btn-ghost" type="button" onClick={() => void save()}>Remove</button>}
      </div>
      <p className="sx-pane-note">{quiet ? `Quiet from ${quiet.from} to ${quiet.to} (${quiet.zone}).` : "Quiet hours are off."} Times are saved in {browserZone()}.</p>
    </form>
  </section>;
}
