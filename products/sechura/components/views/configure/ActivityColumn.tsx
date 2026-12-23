"use client";

import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";
import { LoadFailed } from "@/components/views/ViewStates";
import { Select } from "@/packages/brand/react/controls";
import { attempt } from "@/lib/ui/attempt";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { columnsPanelAction } from "@/app/(work)/configure-actions";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { ColumnsPanelContext } from "@/lib/ui/configure";
import { holdsValue, isCalculated } from "@/lib/ui/field-kinds";
import { addColumnOps } from "@/lib/ui/inplace";
import { useConfigure, verb } from "./useConfigure";

export function WatchFields({ defs, watch, onChange }: { defs: ObjectTypeDef; watch: string[]; onChange: (v: string[]) => void }) {
  const fields = defs.fields.filter((f) => !f.archivedAt && holdsValue(f) && !isCalculated(f) && f.type !== "changed_by");
  return <fieldset className="sx-settings-block">
    <legend>Record who changes these columns</legend>
    {[{ id: "title", name: "Title" }, ...fields].map(({ id, name }) => (
      <label key={id} className="sx-check-row">
        <input type="checkbox" className="sx-check" checked={watch.includes(id)}
          onChange={(e) => onChange(e.target.checked ? [...watch, id] : watch.filter((w) => w !== id))} />{name}
      </label>
    ))}
    <p className="sx-panel-note">Tracking starts with the next change.</p>
  </fieldset>;
}

export function ActivityColumn({ type, name: initial, board, defs, viewFor, onClose }: {
  type: "progress" | "changed_by"; name: string; board: string; defs: ObjectTypeDef;
  viewFor: (key: string) => { key: string; patch: Record<string, unknown> } | undefined; onClose: () => void;
}) {
  const { change, instant } = useConfigure();
  const [name, setName] = useState(initial);
  const [watch, setWatch] = useState<string[]>([]);
  const [sources, setSources] = useState<ColumnsPanelContext["progress"]>();
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unread, setUnread] = useState(false);
  const readSources = () => {
    if (type !== "progress") return;
    void attempt(columnsPanelAction({ board })).then((r) => {
      if (r.ok) setSources(r.data?.progress ?? []);
      setUnread(!r.ok);
    });
  };
  useEffect(readSources, [board, type]); // eslint-disable-line react-hooks/exhaustive-deps
  const source = sources?.[index];
  async function save() {
    const { key, ops } = addColumnOps(defs, { name: name.trim(), type: type === "progress" ? "rollup" : type });
    ops[0]!.options = source
      ? { via: source.via, childType: source.childType, sourceField: source.status, agg: "progress" }
      : { watch: watch.map((id) => defs.fields.find((f) => f.id === id)?.key ?? id) };
    setBusy(true);
    const result = await change(ops, { summary: `Added column ${name.trim()}`, view: viewFor(key) });
    setBusy(false);
    if (result.status === "error") setError(result.error ?? "Could not add that column.");
    else onClose();
  }
  return <Dialog open onClose={onClose}>
    <DialogContent variant="drawer" side="right" size="md" aria-label={initial}>
      <DrawerHeader title={initial} />
      <form className="sx-cols-body sx-settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="sx-field-label">Column name<input className="fx-input" value={name} maxLength={200} required onChange={(e) => setName(e.target.value)} /></label>
        {type === "changed_by" ? <WatchFields defs={defs} watch={watch} onChange={setWatch} /> :
          unread ? <LoadFailed onRetry={() => { setUnread(false); readSources(); }}>Couldn't load linked records and sub-items.</LoadFailed> :
          !sources ? <Loading label="Loading status columns"><Skeleton height={36} /></Loading> :
          !sources.length ? <p className="sx-panel-note">First connect a board or add a sub-item type with a status column.</p> :
          <>
            <label className="sx-field-label">Records and status
              <Select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                {sources.map((s, i) => <option key={i} value={i}>{s.title}</option>)}
              </Select>
            </label>
            <p className="sx-panel-note">Shows the percentage done. Cancelled records are left out.</p>
          </>}
        {error && <p className="sx-labels-error" role="alert">{error}</p>}
        <button className="fx-btn fx-btn-primary" type="submit" disabled={busy || !name.trim() || (type === "progress" ? !source : !watch.length)}>
          {verb(instant.type, "Add column")}
        </button>
      </form>
    </DialogContent>
  </Dialog>;
}
