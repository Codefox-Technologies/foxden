"use client";

import { useState, type CSSProperties } from "react";
import type { Id, RecordRow } from "@/lib/core/types";
import type { PresencePerson } from "@/lib/live/presence-shape";
import { useBoardPresence, useFieldEditors, usePresenceSlot, useRecordPresence, useWritingPresence } from "@/lib/ui/presence";
import { Checkbox } from "@/packages/brand/react/Choice";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { Dialog, DialogContent, DialogTitle } from "@/packages/brand/react/Dialog";
import { setPreferenceAction } from "@/app/(work)/settings/preferences-actions";

function Faces({ people, board }: { people: PresencePerson[]; board?: boolean }) {
  if (!people.length) return null;
  const names = people.map((p) => p.name + (p.guest ? " (guest)" : "") + (board && p.view ? " · " + p.view : "")).join(", ");
  return <span className="sx-live-faces" role="group" aria-label={"Also here · " + names} title={names} tabIndex={0}>
    {!board && "Also here"}<AvatarStack people={people.slice(0, 5)} max={5} size="xs" />
    {people.length > 5 && <span aria-hidden>+{people.length - 5}</span>}
  </span>;
}

export function BoardPresence({ board, view }: { board: Id; view?: Id | null }) {
  usePresenceSlot({ board, view });
  return <Faces board people={useBoardPresence(board)} />;
}

export function RecordPresence({ record, field }: { record: Id; field?: Id }) {
  usePresenceSlot({ record, editing: field ? { record, field } : null });
  return <Faces people={useRecordPresence(record).here} />;
}

export function WritingPresence({ record, text }: { record: Id; text: string }) {
  useWritingPresence(record, text);
  const { writing } = useRecordPresence(record);
  return writing.length ? <p className="sx-panel-note" role="status">{writing.map((p) => p.name).join(", ")} {writing.length === 1 ? "is" : "are"} writing…</p> : null;
}

export function CellActivity({ record, field, editing }: { record: Id; field: Id; editing: boolean }) {
  const editors = useFieldEditors(record, field);
  return <>
    {editing && <Editing record={record} field={field} />}
    {editors && <span className="sx-live-cell" style={{ "--person": "var(--wl-colour-" + editors[0]!.colour + ")" } as CSSProperties}>
      {editors.map((p) => <span key={p.id} style={{ backgroundColor: "var(--wl-colour-" + p.colour + "-fill)", color: "var(--wl-colour-" + p.colour + "-on)" }}>{p.name}</span>)}
    </span>}
  </>;
}

function Editing({ record, field }: { record: Id; field: Id }) {
  usePresenceSlot({ editing: { record, field } });
  return null;
}

export function Dragging({ record }: { record: Id }) {
  usePresenceSlot({ dragging: record });
  return null;
}

export interface EditConflict { row: RecordRow; column: string; value: unknown; stage?: boolean }

export function ChangedField({ conflict, people, take, keep }: {
  conflict: EditConflict; people: readonly { id: string; name: string }[]; take: () => void; keep: () => void;
}) {
  const name = people.find((p) => p.id === conflict.row.updatedBy)?.name ?? "another person";
  return (
    <Dialog open onClose={take}>
      <DialogContent size="sm" aria-label="Review field change">
        <DialogTitle>Changed by {name}</DialogTitle>
        <p>Someone changed this field while you were editing {conflict.row.displayId}. Which version do you want to keep?</p>
        <div className="sx-settings-foot">
          <button type="button" className="fx-btn" onClick={take}>Take theirs</button>
          <button type="button" className="fx-btn fx-btn-primary" onClick={keep}>Keep mine</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function PresenceSetting({ initial }: { initial: boolean }) {
  const [share, setShare] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function save(next: boolean) {
    setSaving(true);
    setError("");
    try {
      const result = await setPreferenceAction("presence", { share: next });
      if (!result.ok) setError(result.error ?? "Couldn’t save this preference.");
      else setShare(next);
    } catch { setError("Couldn’t save this preference. Check your connection."); }
    finally { setSaving(false); }
  }
  return <section className="sx-pane sx-pane-form wl-form" aria-labelledby="sx-presence">
    <h2 id="sx-presence" className="sx-pane-title">Presence</h2>
    <Checkbox checked={share} disabled={saving} onCheckedChange={(next) => void save(next)} label="Show others when I’m here"
      description="People with access can see which board or record you’re on and when you’re editing, dragging a card or writing an update. Your draft stays private." />
    {error && <p role="alert">{error}</p>}
  </section>;
}
