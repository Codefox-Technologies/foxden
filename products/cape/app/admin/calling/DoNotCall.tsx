"use client";
import { useMemo, useState } from "react";
import { typedNumberHint } from "@/lib/outbound/rule-words";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Chip } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty, IdentCell } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { SearchInput } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { ApiError, EditorDialog, Field, Loading, request, toastFailure, useResource } from "../ui";
import styles from "../Admin.module.css";
import { CUSTOMERS } from "@/lib/place-names";

type Entry = { id: string; number: string; e164: string; scope: "tenant" | "client" | "campaign"; source: string; reason: string | null; addedBy: string | null;
  addedAt: string; interactionId: string | null; removedAt: string | null; removedBy: string | null; inFennec: boolean };
type Draft = { number: string; reason: string };
const blank: Draft = { number: "", reason: "" };
const PAGE = 25;
const SOURCES: Record<string, string> = { objection: "Asked on a call", "tenant-block": "Added by a manager", fennec: `From ${CUSTOMERS}`, registry: "From the national list", import: "From a call list" };
/** Fennec took this number too, and Cape asks it before every call, so taking it off here is only half of it. */
const IN_FENNEC = `${CUSTOMERS} has it as do not call too, and keeps it: allow calls again on the contact there as well, or calls stay blocked.`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default function DoNotCall() {
  const [showRemoved, setShowRemoved] = useState(false);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const resource = useResource<{ entries: Entry[]; homeCountry?: string }>(`/api/admin/suppression${showRemoved ? "?removed=1" : ""}`);
  const entries = resource.data?.entries;
  const q = query.trim().toLowerCase(), digits = q.replace(/\D/g, "");
  const rows = useMemo(() => !entries ? [] : !q ? entries : entries.filter(e => [e.reason, e.addedBy, SOURCES[e.source]].some(v => v?.toLowerCase().includes(q))
    || (digits.length > 0 && (e.number.replace(/\D/g, "").includes(digits) || e.e164.includes(digits)))), [entries, q, digits]);
  if (!resource.data || !entries) return <Loading resource={resource} />;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE)), at = Math.min(page, pages);
  const shown = rows.slice((at - 1) * PAGE, at * PAGE);
  const search = (value: string) => { setQuery(value); setPage(1); };
  /** Undo: putting the number back is the list's own add. Only for an entry for every line: the add is that. */
  async function putBack(entry: Entry) {
    try {
      const result = await request<{ entry: Entry }>("/api/admin/suppression", "POST", { action: "add", number: entry.e164, ...(entry.reason ? { reason: entry.reason } : {}) });
      resource.setData(current => current ? { ...current, entries: [result.entry, ...current.entries] } : current);
      toast(`${entry.number} is back on the list`, { tone: "success" });
    } catch (failure) {
      // Someone (another tab, an agent's after-the-call form) put it back first: it is blocked, which is what Undo asked for.
      if (failure instanceof ApiError && failure.code === "already_listed") { resource.refresh(); toast(`${entry.number} is back on the list`, { tone: "success" }); }
      else toastFailure(`${entry.number} wasn’t put back on the list`, failure);
    }
  }
  async function remove(entry: Entry) {
    try {
      const result = await request<{ entry: Entry }>("/api/admin/suppression", "POST", { action: "remove", id: entry.id });
      resource.setData(current => current ? { ...current, entries: showRemoved ? current.entries.map(e => e.id === entry.id ? result.entry : e) : current.entries.filter(e => e.id !== entry.id) } : current);
      toast(`${entry.number} taken off the list`, { tone: "success", description: entry.inFennec ? IN_FENNEC : "Your team may call it again.",
        ...(entry.scope === "tenant" ? { action: { label: "Undo", onClick: () => void putBack(entry) } } : {}) });
    } catch (failure) { toastFailure(`${entry.number} wasn’t taken off the list`, failure); }
  }
  const addButton = (primary: boolean) => <button type="button" className={`fx-btn fx-btn-sm${primary ? " fx-btn-primary" : ""}`} onClick={() => setAdding(true)}>Add a number</button>;
  return <>
    <SettingsSection title="Numbers on the list" description="Every call is checked against this list when it is placed and again just before the number rings, on every line and for every agent."
      actions={addButton(true)}><div className={styles.stack}>
      <Table embedded stack caption="Numbers on the do-not-call list" toolbar={<ToolbarBand label="Search and filter the list">
        <div className="fx-toolbar-grow"><SearchInput aria-label="Search by number, reason or name" placeholder="Search by number, reason or name" value={query} onChange={e => search(e.target.value)} /></div>
        <Checkbox size="sm" label="Show removed" checked={showRemoved} onChange={e => { setShowRemoved(e.target.checked); setPage(1); }} />
      </ToolbarBand>}>
        <THead><Tr><Th>Number</Th><Th>Why</Th><Th>Who added it</Th><Th>When</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
        <TBody>{!entries.length ? <TableEmpty columns={5} bare headingLevel={3} title={showRemoved ? "No numbers, on the list or removed." : "No numbers on the list yet."}
            hint="When an agent chooses “Do not call” after a call, or you add a number, it appears here." action={addButton(false)} />
          : !rows.length ? <TableEmpty columns={5} bare filtered headingLevel={3} title="No number matches your search."
            action={<button type="button" className="fx-btn fx-btn-sm" onClick={() => search("")}>Clear search</button>} />
          : shown.map(entry => <Tr key={entry.id} data-removed={entry.removedAt ? true : undefined}>
            <Td><IdentCell title={<span className={styles.mono}>{entry.number}</span>} titleText={entry.number}
              flags={entry.removedAt ? <Chip tone="quiet" size="sm">Removed</Chip> : undefined}
              sub={entry.removedAt ? `Taken off ${day(entry.removedAt)}${entry.removedBy ? ` by ${entry.removedBy}` : ""}` : undefined} /></Td>
            <Td>{entry.reason ? `“${entry.reason}”` : <span className={styles.muted}>No reason given</span>}</Td>
            <Td>{SOURCES[entry.source] ?? "Added"}{entry.addedBy ? <span className={styles.muted}> · {entry.addedBy}</span> : null}</Td>
            <Td>{day(entry.addedAt)}</Td>
            <Td align="end">{!entry.removedAt && <RowActions label={`Actions for ${entry.number}`} actions={[{ label: "Take off the list", tone: "danger", run: () => remove(entry),
              confirm: { title: `Take ${entry.number} off the list?`, message: `${entry.inFennec ? IN_FENNEC : `Your team may call ${entry.number} again, on every line.`} The list keeps a record that it was on it, who added it and who took it off.`,
                confirmLabel: "Take it off", tone: "danger" } }]} />}</Td>
          </Tr>)}</TBody>
      </Table>
      {pages > 1 && <div className={styles.pager}>
        <button type="button" className="fx-btn fx-btn-sm" disabled={at <= 1} onClick={() => setPage(at - 1)}>Previous</button>
        <span className={styles.muted}>Page {at} of {pages} · {rows.length} numbers</span>
        <button type="button" className="fx-btn fx-btn-sm" disabled={at >= pages} onClick={() => setPage(at + 1)}>Next</button>
      </div>}
    </div></SettingsSection>

    <EditorDialog open={adding} onClose={() => setAdding(false)} title="Add a number to the do-not-call list" description="It is blocked at once, for every line and every agent."
      submitLabel="Add to the list" savedLabel="Number added to the do-not-call list." initial={blank} save={async draft => {
        try {
          const result = await request<{ entry: Entry }>("/api/admin/suppression", "POST", { action: "add", number: draft.number, ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}) });
          resource.setData(current => current ? { ...current, entries: [result.entry, ...current.entries] } : current);
          return draft;
        } catch (failure) {
          if (failure instanceof ApiError && failure.code === "already_listed") throw new ApiError(400, "invalid_request", [{ path: "number", message: "This number is already on the list." }]);
          throw failure;
        }
      }}>{(draft, set) => <>
      <Field name="number" label="Phone number" hint={typedNumberHint(resource.data?.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" maxLength={40} value={draft.number} onChange={e => set({ ...draft, number: e.target.value })} />}</Field>
      <Field name="reason" label="Why (optional)" hint="For whoever reads the list later, for example “Asked by email”.">{props => <input {...props} className="fx-input" maxLength={200} autoComplete="off" value={draft.reason} onChange={e => set({ ...draft, reason: e.target.value })} />}</Field>
    </>}</EditorDialog>
  </>;
}
