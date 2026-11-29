"use client";
import { typedNumberHint } from "@/lib/outbound/rule-words";
import { useState } from "react";
import AdminPage from "../AdminPage";
import { EmptyState } from "../../components/States";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Chip } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Table, THead, TBody, Tr, Th, Td } from "@/packages/brand/react/Table";
import { ApiError, Editor, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Readout } from "../Instruments";
import styles from "../Admin.module.css";
import own from "./DoNotCall.module.css";

type Entry = { id: string; number: string; e164: string; scope: "tenant" | "client" | "campaign"; source: string; reason: string | null; addedBy: string | null;
  addedAt: string; interactionId: string | null; removedAt: string | null; removedBy: string | null };
type Draft = { number: string; reason: string };
const blank: Draft = { number: "", reason: "" };
const sources: Record<string, string> = { objection: "Asked on a call", "tenant-block": "Added by a manager", fennec: "From Fennec", registry: "From the registry", import: "Imported" };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/**
 * Plan 03 P2: the do-not-call list. Nobody here may call a number on it: every call is checked when it is decided and
 * again just before it is dialled. Agents add a number by choosing "Do not call" at wrap-up (with the call as the
 * record of it); admins add and remove numbers here. Nothing is ever deleted — a removed number keeps who added it and
 * why, and says who removed it.
 */
export default function DoNotCall() {
  const [showRemoved, setShowRemoved] = useState(false);
  const resource = useResource<{ entries: Entry[]; homeCountry?: string }>(`/api/admin/suppression${showRemoved ? "?removed=1" : ""}`);
  const confirm = useConfirm();
  const [removing, setRemoving] = useState<string | null>(null);
  /** Review F5 (M8): busy while a removal is asked — a double press had shown a false failure. */
  const [removingBusy, setRemovingBusy] = useState(false);
  const entries = resource.data?.entries;
  const inForce = entries?.filter(e => !e.removedAt) ?? [];
  const head = { title: "Do not call", description: "Numbers nobody here may call. Every call is checked against this list when it is placed and again just before it is dialled. Agents add a number by choosing “Do not call” at wrap-up.",
    scope: entries && <Readout value={inForce.length} label={inForce.length === 1 ? "number" : "numbers"} detail="blocked for every line" /> };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  /** CC-32: Undo in place of a confirm — putting the number back is the list's own add, and blocking a number is the safe
   *  way. Only for an entry for every line: the add is that, so it would widen one client's or campaign's entry. */
  async function putBack(entry: Entry) {
    try {
      const result = await request<{ entry: Entry }>("/api/admin/suppression", "POST", { action: "add", number: entry.e164, ...(entry.reason ? { reason: entry.reason } : {}) });
      resource.setData(current => current ? { ...current, entries: [result.entry, ...current.entries] } : current);
      toast(`${entry.number} is back on the list`, { tone: "success" });
    } catch (failure) {
      // Someone (another tab, an agent's wrap-up) put it back first: it is blocked, which is what Undo asked for.
      if (failure instanceof ApiError && failure.code === "already_listed") { resource.refresh(); toast(`${entry.number} is back on the list`, { tone: "success" }); }
      else toastFailure(`${entry.number} wasn’t put back on the list`, failure);
    }
  }
  async function remove(entry: Entry) {
    if (removingBusy) return;
    const undoable = entry.scope === "tenant";
    if (!undoable && !await confirm({ title: `Remove ${entry.number} from the list?`, message: `Anyone here may call ${entry.number} again, on every line. The entry stays in the list’s history, with who removed it.`, confirmLabel: `Confirm remove ${entry.number}`, cancelLabel: "Keep", tone: "danger" })) return;
    setRemoving(entry.id); setRemovingBusy(true);
    try {
      const result = await request<{ entry: Entry }>("/api/admin/suppression", "POST", { action: "remove", id: entry.id });
      resource.setData(current => current ? { ...current, entries: showRemoved ? current.entries.map(e => e.id === entry.id ? result.entry : e) : current.entries.filter(e => e.id !== entry.id) } : current);
      toast(`${entry.number} removed from the list`, { tone: "success", description: "Anyone here may call it again, on every line.",
        ...(undoable ? { action: { label: "Undo", onClick: () => void putBack(entry) } } : {}) });
    } catch (failure) { toastFailure(`${entry.number} wasn’t removed`, failure); }
    finally { setRemovingBusy(false); setRemoving(null); }
  }
  return <AdminPage {...head}>
    <Editor title="Add a number" submitLabel="Add to the list" savedLabel="Number added." description="It is blocked at once, for every line and every agent." initial={blank} save={async draft => {
      try {
        const result = await request<{ entry: Entry }>("/api/admin/suppression", "POST", { action: "add", number: draft.number, ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}) });
        resource.setData(current => current ? { ...current, entries: [result.entry, ...current.entries] } : current);
        return blank;
      } catch (failure) {
        if (failure instanceof ApiError && failure.code === "already_listed") throw new ApiError(400, "invalid_request", [{ path: "number", message: "This number is already on the list." }]);
        throw failure;
      }
    }}>{(draft, set) => <div className={own.addGrid}>
      <Field name="number" label="Phone number" hint={typedNumberHint(resource.data?.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" maxLength={40} value={draft.number} onChange={e => set({ ...draft, number: e.target.value })} />}</Field>
      <Field name="reason" label="Why (optional)" hint="For whoever reads the list later.">{props => <input {...props} className="fx-input" maxLength={200} autoComplete="off" value={draft.reason} onChange={e => set({ ...draft, reason: e.target.value })} />}</Field>
    </div>}</Editor>
    <div className={styles.stack}>
    <SectionHead title="On the list" count={inForce.length} actions={<Checkbox size="sm" label="Show removed numbers" checked={showRemoved} onChange={e => setShowRemoved(e.target.checked)} />} />
    {inForce.length === 0 && !showRemoved && <EmptyState headingLevel={3} title="No numbers yet." hint="When an agent chooses “Do not call” at wrap-up, the number appears here." />}
    {!!entries?.length && <Table stack caption="Numbers on the do-not-call list"><THead><Tr><Th>Number</Th><Th>Added</Th><Th>Why</Th><Th><span className="fx-sr-only">Remove</span></Th></Tr></THead>
      <TBody>{entries.map(entry => <Tr key={entry.id}>
        <Td><span className={own.number}>{entry.number}</span>{entry.removedAt && <> <Chip tone="quiet" size="sm">Removed</Chip></>}</Td>
        <Td><span className={own.meta}>{sources[entry.source] ?? entry.source}{entry.addedBy ? ` · ${entry.addedBy}` : ""} · {day(entry.addedAt)}</span>
          {entry.removedAt && <span className={own.meta}>Removed{entry.removedBy ? ` by ${entry.removedBy}` : ""} · {day(entry.removedAt)}</span>}</Td>
        <Td>{entry.reason && <>“{entry.reason}”</>}</Td>
        <Td align="end" label="">{!entry.removedAt && <button type="button" className="fx-btn fx-btn-sm" disabled={removing === entry.id} onClick={() => void remove(entry)}>{removing === entry.id ? "Removing…" : `Remove ${entry.number}`}</button>}</Td>
      </Tr>)}</TBody></Table>}
    </div>
  </AdminPage>;
}
