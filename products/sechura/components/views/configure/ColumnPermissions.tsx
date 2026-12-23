"use client";

import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import { VISIBILITY_COPY } from "@codefox/shared/access/copy.ts";
import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";
import { permissionOps, whoText, type ColumnPermissionState, type Who } from "@/lib/ui/column-permissions";
import { columnPermissionsAction } from "@/app/(work)/configure-actions";
import { Dialog, DialogContent, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { ICON_SM } from "@/components/ui/icons";
import { useConfigure } from "./useConfigure";

/**
 * Admins can always see and edit. A column a calculated field reads can't be hidden from people who'd still
 * see that field: the refusal names it.
 */
const BASE = [
  { value: "members", label: "Members" },
  { value: "guests", label: "Guests" },
  { value: "agents", label: "Agents" },
];

function WhoPicker({ legend, who, setWho, options, everyone, only }: {
  legend: string; who: Who; setWho: (w: Who) => void;
  options: Array<{ value: string; label: string }>; everyone: string; only: string;
}) {
  return (
    <fieldset className="sx-perm-set">
      <legend className="sx-perm-legend">{legend}</legend>
      <Segmented size="sm" label={legend} value={who === null ? "all" : "some"}
        options={[{ value: "all", label: everyone }, { value: "some", label: only }]}
        onValueChange={(v) => setWho(v === "all" ? null : who ?? [])} />
      {who !== null && (
        <div className="sx-perm-chips" role="group" aria-label={`${legend}: who besides managers`}>
          <span className="fx-chip fx-chip-quiet" aria-disabled="true" title="Managers always can">{VISIBILITY_COPY.admins.chip}</span>
          {options.map((o) => {
            const on = who.includes(o.value);
            return (
              <button key={o.value} type="button" className="fx-chip sx-perm-chip" aria-pressed={on}
                onClick={() => setWho(on ? who.filter((x) => x !== o.value) : [...who, o.value])}>{o.label}</button>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

export function ColumnPermissions({ field, defs, onClose }: { field: FieldDef; defs: ObjectTypeDef; onClose: () => void }) {
  const { change, board } = useConfigure();
  const [state, setState] = useState<ColumnPermissionState | null>(null);
  const [view, setView] = useState<Who>(null);
  const [edit, setEdit] = useState<Who>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let live = true;
    setUnread(null);
    void attempt(columnPermissionsAction({ board, field: field.key })).then((r) => {
      if (!live) return;
      if (!r.ok || !r.data) return setUnread(r.error ?? "This column's permissions can't be read.");
      setState(r.data);
      setView(r.data.view);
      setEdit(r.data.edit);
    });
    return () => { live = false; };
  }, [board, field.key, tries]);

  const options = [...BASE, ...(state?.bundles ?? []).map((b) => ({ value: `bundle:${b.key}`, label: b.name }))];
  // Editing narrows within seeing: only people who can see it are offered for editing.
  const editOptions = view === null ? options : options.filter((o) => view.includes(o.value));

  async function save() {
    if (!state) return;
    const ops = permissionOps(defs.key, field.id, state, { view, edit });
    if (!ops.length) return onClose();
    setBusy(true);
    setError(null);
    const out = await change(ops, { summary: `${field.name}: seen by ${whoText(view, state.bundles)}, edited by ${edit === null ? (view === null ? "everyone" : "whoever sees it") : whoText(edit, state.bundles)}`, quiet: true });
    setBusy(false);
    if (out.status === "error") return setError(out.error ?? "That didn't go through.");
    onClose();
  }

  return (
    <Dialog open onClose={onClose}>
      <DialogContent variant="drawer" side="right" size="md" className="sx-col-settings" aria-label={`${field.name} permissions`}>
        <DrawerHeader title={`${field.name} permissions`} subtitle="Who can see and change this column, on every board of its type. Managers always can, and approve changes here." />
        <form className="sx-settings-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {unread ? <LoadFailed onRetry={() => setTries((n) => n + 1)}>{unread}</LoadFailed>
            : !state && <Loading label="Loading this column's permissions"><Skeleton width="40%" height={14} /><Skeleton height={36} /><Skeleton width="40%" height={14} /><Skeleton height={36} /></Loading>}
          {state && (
            <>
              <WhoPicker legend="Who can see it" who={view} everyone="Everyone" only="Only some people" options={options}
                setWho={(w) => { setView(w); if (w !== null && edit !== null) setEdit(edit.filter((x) => w.includes(x))); }} />
              <WhoPicker legend="Who can edit it" who={edit} everyone={view === null ? "Everyone" : "Whoever can see it"} only="Only some people" options={editOptions} setWho={setEdit} />
              <p className="sx-panel-note"><Lock {...ICON_SM} aria-hidden /> People who can't see it don't get it anywhere: not in views, search, exports, history, notifications or the API. Named people keep their records; the column still hides from them.</p>
              {state.others.length > 0 && <p className="sx-panel-note">Also on this column: {state.others.join("; ")}. Change those in Settings.</p>}
            </>
          )}
          {error && <p className="sx-labels-error" role="alert">{error}</p>}
          <div className="sx-settings-foot">
            <button type="button" className="fx-btn fx-btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="fx-btn fx-btn-primary" disabled={busy || !state}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
