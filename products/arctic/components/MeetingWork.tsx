"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@codefox/shared/http/client";
import type { WorkPlaces } from "@codefox/shared/suite/work-messages.ts";
import { Button, Select } from "@brand/react/controls";
import { Checkbox } from "@brand/react/Choice";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@brand/react/Dialog";
import { Field } from "@brand/react/Form";
import { Alert } from "@brand/react/Notice";
import { AppAction, FromApp } from "@brand/react/OtherApp";
import { toast } from "@brand/react/Toaster";
import { errorMessage } from "@brand/react/toast-store";
import { withBasePath } from "@codefox/shared/http/base-path";
import { visibilityOf, type ActionItem, type Meeting } from "@/lib/types";
import type { MeetingWork } from "@/lib/work";

const pathOf = (id: string) => withBasePath(`/api/meetings/${encodeURIComponent(id)}/work`);

export function useMeetingWork(meeting: Meeting) {
  const [work, setWork] = useState<MeetingWork>({ linked: false, items: {} });
  const { id, summary } = meeting;
  const reload = useCallback(() => {
    if (!summary?.actionItems.length) return;
    apiFetch<MeetingWork>(pathOf(id), { cache: "no-store" }).then(setWork, () => {});
  }, [id, summary]);
  useEffect(reload, [reload]);
  return { ...work, reload };
}

/** The item is finished on the board, and this tick follows. */
export function OnBoard({ url }: { url: string }) {
  return <FromApp app="sechura" href={url} className="shrink-0">In Work</FromApp>;
}

/** The client's own items are not chosen by default. */
export function PutOnBoard({ meeting, items, put }: { meeting: Meeting; items: ActionItem[]; put: () => void }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <>
      <AppAction app="sechura" size="sm" variant="ghost" onClick={() => setOpen(true)}>Add to Work</AppAction>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>{open && <PutForm meeting={meeting} items={items} close={() => setOpen(false)} put={put} />}</DialogContent>
      </Dialog>
    </>
  );
}

type Places = Extract<WorkPlaces, { state: "found" }>;
function PutForm({ meeting, items, close, put }: { meeting: Meeting; items: ActionItem[]; close: () => void; put: () => void }) {
  const outside = new Set((meeting.invitedAttendees ?? []).filter((a) => !a.isOrgMember).map((a) => a.email.toLowerCase()));
  const [chosen, setChosen] = useState(() => new Set(items.filter((a) => !a.ownerEmail || !outside.has(a.ownerEmail.toLowerCase())).map((a) => a.id)));
  const [places, setPlaces] = useState<Places>();
  const [board, setBoard] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    apiFetch<Places>(`${pathOf(meeting.id)}/places`, { cache: "no-store" }).then(
      (found) => {
        if (!live) return;
        setPlaces(found);
        setBoard(found.suggested ?? "");
      },
      (failure) => live && setError(errorMessage(failure)),
    );
    return () => { live = false; };
  }, [meeting.id]);
  // An item leaves this list as it lands on the board, so after a stop half way the same press goes on with the rest.
  const picked = items.filter((a) => chosen.has(a.id));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !board || !picked.length) return;
    setBusy(true);
    setError("");
    try {
      const { added } = await apiFetch<{ added: number }>(pathOf(meeting.id), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ boardId: board, itemIds: picked.map((a) => a.id) }),
      });
      toast(`${added === 1 ? "1 item" : `${added} items`} on ${places?.boards.find((b) => b.id === board)?.name ?? "the board"}`, { tone: "success" });
      close();
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
    put();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogTitle>Add to Work</DialogTitle>
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}
      {places && !places.boards.length && <Alert>There is no board you can add to with a title alone. Make one in Work first.</Alert>}
      <Field label="Board" hint={visibilityOf(meeting) === "org" ? undefined : "Everybody on the board can read these items. The meeting stays closed to them."}>
        <Select value={board} disabled={!places?.boards.length} onChange={(event) => setBoard(event.target.value)}>
          {!board && <option value="">{places?.boards.length ? "Choose a board" : places || error ? "No boards" : "Reading your boards"}</option>}
          {places?.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      </Field>
      <fieldset className="flex max-h-72 flex-col gap-2 overflow-y-auto">
        <legend className="sr-only">Items</legend>
        {items.map((a) => (
          <Checkbox
            key={a.id}
            checked={chosen.has(a.id)}
            onCheckedChange={() => setChosen((was) => { const next = new Set(was); if (!next.delete(a.id)) next.add(a.id); return next; })}
            label={<>{a.text}{a.owner && <span className="ml-2 text-muted-foreground">{a.owner}</span>}</>}
          />
        ))}
      </fieldset>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy || !board || !picked.length}>{busy ? "Adding" : picked.length === 1 ? "Add 1 item" : `Add ${picked.length} items`}</Button>
      </DialogFooter>
    </form>
  );
}
