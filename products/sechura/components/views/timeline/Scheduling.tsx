"use client";

import { Alert } from "@/packages/brand/react/Notice";
import { useState } from "react";
import type { ReschedulePlan } from "@/lib/core/schedule/plan";
import type { TimelineData } from "@/lib/ui/view-data";
import type { FieldDef } from "@/lib/core/types";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Select } from "@/components/ui/Select";
import { useConfigure } from "../configure/useConfigure";

export function Scheduling({ board, data, checkboxes, close }: {
  board: string; data: TimelineData; checkboxes: FieldDef[]; close: () => void;
}) {
  const { change, instant } = useConfigure();
  const schedule = data.schedule!;
  const [auto, setAuto] = useState(schedule.auto);
  const [pin, setPin] = useState(schedule.settings?.pin ?? "");
  const [calendar, setCalendar] = useState(schedule.settings?.calendar ?? "");
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    const rule = {
      ...(auto ? { auto, start: data.startField.key, end: data.endField?.key ?? null, dependency: data.dependencyField!.key } : {}),
      ...(pin ? { pin } : {}), ...(calendar ? { calendar } : {}),
    };
    const outcome = await change([{ op: "update_board", key: board, set: { schedule: Object.keys(rule).length ? rule : null } }], { summary: "Changed timeline scheduling" });
    setSaving(false);
    if (outcome.status !== "error") close();
  }
  return (
    <Dialog open onClose={close}>
      <DialogContent variant="drawer" side="right" size="md" className="sx-board-settings" aria-label="Scheduling">
        <DrawerHeader title="Scheduling" subtitle="Applies to this board" />
        <section className="sx-settings-block">
          <h3 className="sx-settings-h">Auto-scheduling</h3>
          <Segmented size="sm" label="Auto-scheduling" value={auto ? "on" : "off"} onValueChange={(v) => setAuto(v === "on")}
            options={[{ value: "off", label: "Off" }, { value: "on", label: "On" }]} />
          <p className="sx-panel-note">When you move a task, preview new dates for tasks that depend on it through {data.dependencyField!.name}. You can undo the whole move at once.</p>
          {schedule.settings?.auto && !schedule.auto && <Alert tone="warning" size="sm">Saving here replaces the scheduling rule for another timeline on this board.</Alert>}
        </section>
        <section className="sx-settings-block">
          <h3 className="sx-settings-h">Working days</h3>
          <Select label="Business calendar" value={calendar} options={[{ id: "", label: "Workspace default" }, ...schedule.calendars.map((c) => ({ id: c.key, label: c.name }))]} onChange={setCalendar} />
          <p className="sx-panel-note">Lag counts working days. Without a calendar, the week runs from Monday to Friday.</p>
          <h3 className="sx-settings-h">Keep dates fixed</h3>
          <Select label="Fixed dates" value={pin} options={[{ id: "", label: "No fixed dates" }, ...checkboxes.map((f) => ({ id: f.key, label: f.name }))]} onChange={setPin} />
          <p className="sx-panel-note">{checkboxes.length ? "Tick this field on a task to keep its dates when another task moves." : "Add a tick box field to pin individual tasks."}</p>
          <div className="sx-settings-foot"><button type="button" className="fx-btn fx-btn-primary" disabled={saving} onClick={() => void save()}>{instant.board ? "Save" : "Propose"}</button></div>
        </section>
      </DialogContent>
    </Dialog>
  );
}

export function SchedulePreview({ plan, finish }: { plan: ReschedulePlan; finish: (ok: boolean) => void }) {
  const dates = ({ start, end }: { start: string; end: string | null }) => start === end || !end ? start : start + " to " + end;
  return (
    <Dialog open onClose={() => finish(false)}>
      <DialogContent variant="drawer" side="right" size="md" className="sx-board-settings" aria-label="Review schedule">
        <DrawerHeader title="Review schedule" subtitle="Undo all these date changes together" />
        <section className="sx-settings-block">
          <h3 className="sx-settings-h">{plan.moves.length} {plan.moves.length === 1 ? "task" : "tasks"} will move</h3>
          {plan.moves.map((m) => <div key={m.id}><strong>{m.displayId} {m.title}</strong><div className="sx-panel-note">{dates(m.from)} → {dates(m.to)}</div></div>)}
          {!!plan.skipped.length && <h3 className="sx-settings-h">Keeping their dates</h3>}
          {plan.skipped.map((m) => <div key={m.id}>{m.displayId} {m.title} · {m.reason === "pinned" ? "Pinned" : "Read only"}</div>)}
          <div className="sx-settings-foot">
            <button type="button" className="fx-btn" onClick={() => finish(false)}>Cancel</button>
            <button type="button" className="fx-btn fx-btn-primary" onClick={() => finish(true)}>Apply changes</button>
          </div>
        </section>
      </DialogContent>
    </Dialog>
  );
}
