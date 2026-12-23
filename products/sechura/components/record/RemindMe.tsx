"use client";

import { attempt } from "@/lib/ui/attempt";
import { useState } from "react";
import { BellPlus } from "lucide-react";
import { ICON } from "@/components/ui/icons";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Tooltip } from "@/packages/brand/react/Popover";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { browserZone, PRESET_LABEL, presetTime, REMINDER_PRESETS } from "@/lib/core/reminders/presets";
import type { ReminderView } from "@/lib/core/reminders/reminders";
import { remindersAction } from "@/app/(work)/reminder-actions";
import { NESTED } from "./nested";

function localTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function RemindMe({ recordId }: { recordId: string }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ReminderView[]>([]);
  const [editing, setEditing] = useState<string>();
  const [when, setWhen] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function edit(r?: ReminderView) {
    setEditing(r?.id);
    setWhen(localTime(r?.remindAt ?? presetTime("in_1_hour", new Date(), browserZone())));
    setNote(r?.note ?? "");
    setError("");
  }
  async function refresh(change?: Parameters<typeof remindersAction>[1]) {
    setBusy(true);
    setError("");
    try {
      const result = await attempt(remindersAction(recordId, change));
      if (!result.data) return setError(result.error ?? "Unable to load reminders.");
      setItems(result.data);
      if (change?.action === "save") {
        setOpen(false);
        toast(editing ? "Reminder updated." : "Reminder set.", { tone: "success" });
      }
      if (change?.action === "cancel" && editing === change.id) edit();
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    } finally { setBusy(false); }
  }
  return <>
    <Tooltip content="Remind me">
      <button type="button" className="sx-icon-btn" aria-label="Remind me" onClick={() => {
        edit(); setOpen(true); setItems([]); void refresh();
      }}><BellPlus {...ICON} aria-hidden /></button>
    </Tooltip>
    <Dialog open={open} onClose={() => setOpen(false)}>
      <DialogContent {...NESTED} aria-label="Remind me" size="sm">
        <DialogTitle>{editing ? "Edit reminder" : "Remind me"}</DialogTitle>
        <p className="wl-muted">Only you can see these reminders.</p>
        {items.map((r) => { const at = r.remindAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); return <div key={r.id} className="wl-row">
          <button type="button" className="fx-btn fx-btn-ghost" disabled={busy} onClick={() => edit(r)}
            aria-label={`Edit reminder for ${at}`}>{at}</button>
          <span className="sx-reminder-note" title={r.note ?? ""}>{r.note}</span>
          <button type="button" className="fx-btn fx-btn-ghost" disabled={busy} onClick={() => void refresh({ action: "cancel", id: r.id })}
            aria-label={`Remove reminder for ${at}`}>Remove</button>
        </div>; })}
        <form className="wl-form" onSubmit={(event) => {
          event.preventDefault();
          const date = new Date(when);
          if (!Number.isFinite(date.getTime()) || localTime(date) !== when) return setError("Choose a valid local time.");
          void refresh({ action: "save", id: editing, at: date.toISOString(), note });
        }}>
          <div className="wl-row">
            {REMINDER_PRESETS.map((preset) => <button key={preset} type="button" className="fx-btn fx-btn-secondary fx-btn-sm"
              onClick={() => setWhen(localTime(presetTime(preset, new Date(), browserZone())))}>{PRESET_LABEL[preset]}</button>)}
          </div>
          <label>Date and time ({open ? browserZone() : ""})
            <Input required type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </label>
          <label>Note (optional)<Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
          {error && <p role="alert">{error}</p>}
          <DialogFooter>
            <DialogClose type="button" className="fx-btn fx-btn-ghost">Cancel</DialogClose>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy}>{editing ? "Save changes" : "Set reminder"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
