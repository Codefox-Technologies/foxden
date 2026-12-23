"use client";
import { useState } from "react";
import { typedNumberHint } from "@/lib/outbound/rule-words";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty, IdentCell } from "@/packages/brand/react/Table";
import { RowActions } from "@/packages/brand/react/RowActions";
import { ApiError, EditorDialog, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { displayNumber } from "../readiness";
import styles from "../Admin.module.css";
type Destination = { id: string; label: string; e164: string; maxMinutes: number; createdAt: string };
type Draft = { label: string; e164: string; maxMinutes: number };
const blank: Draft = { label: "", e164: "", maxMinutes: 30 };
const minutes = (value: number) => value >= 60 && value % 60 === 0 ? `${value / 60} ${value === 60 ? "hour" : "hours"}` : `${value} minutes`;

/** The only outside numbers an agent can pass a caller to. Agents pick one by name; nobody types a number on a call. */
export default function OutsideNumbers() {
  const resource = useResource<{ destinations: Destination[]; homeCountry?: string }>("/api/admin/destinations");
  const [editing, setEditing] = useState<Destination | "new" | null>(null);
  if (!resource.data) return <Loading resource={resource} />;
  const destinations = resource.data.destinations;
  async function remove(destination: Destination) {
    try {
      await request(`/api/admin/destinations/${encodeURIComponent(destination.id)}`, "DELETE");
      resource.setData(current => current ? { ...current, destinations: current.destinations.filter(item => item.id !== destination.id) } : current);
      toast(`${destination.label} removed`, { tone: "success", description: "Your team no longer sees it in the transfer list." });
    } catch (failure) { toastFailure(`${destination.label} wasn’t removed`, failure); }
  }
  const editingRow = editing && editing !== "new" ? editing : null;
  return <>
    <SettingsSection title="Passing a call outside" description="Your team sees these by name in the transfer list. The caller stays on your line, and is put back in the queue when the time limit runs out."
      actions={<button type="button" className="fx-btn fx-btn-sm fx-btn-primary" onClick={() => setEditing("new")}>Add outside number</button>}>
      <Table embedded stack caption="Outside numbers">
        <THead><Tr><Th>Name</Th><Th>Number</Th><Th>Time limit</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
        <TBody>{!destinations.length ? <TableEmpty columns={4} bare headingLevel={3} title="No outside numbers yet."
          hint="Until you add one, calls can be passed only to colleagues and the queue." action={<button type="button" className="fx-btn fx-btn-sm" onClick={() => setEditing("new")}>Add outside number</button>} />
          : destinations.map(destination => <Tr key={destination.id}>
            <Td><IdentCell title={destination.label} /></Td>
            <Td><span className={styles.mono}>{displayNumber(destination.e164)}</span></Td>
            <Td>{minutes(destination.maxMinutes)}</Td>
            <Td align="end"><RowActions label={`Actions for ${destination.label}`} actions={[
              { label: "Edit", run: () => setEditing(destination) },
              { label: "Remove", tone: "danger", run: () => remove(destination), confirm: { title: `Remove ${destination.label}?`,
                message: `Your team will no longer see ${destination.label} (${displayNumber(destination.e164)}) in the transfer list. A call already passed there is not cut off.`, confirmLabel: "Remove", tone: "danger" } },
            ]} /></Td>
          </Tr>)}</TBody>
      </Table>
      {destinations.length > 0 && <p className={styles.muted}>Only calls that came in can be passed outside. Each line can have a few outside calls at once, at most 50 a day, within the daily budget in Settings › Calling rules.</p>}
    </SettingsSection>

    <EditorDialog key={editingRow?.id ?? "new"} open={editing !== null} onClose={() => setEditing(null)}
      title={editingRow ? `Edit ${editingRow.label}` : "Add an outside number"}
      description={editingRow ? displayNumber(editingRow.e164) : "Your team will see it by name in the transfer list."}
      submitLabel={editingRow ? "Save" : "Add number"} savedLabel={editingRow ? `${editingRow.label} saved.` : "Outside number added."}
      initial={editingRow ? { label: editingRow.label, e164: editingRow.e164, maxMinutes: editingRow.maxMinutes } : blank}
      save={async draft => {
        if (editingRow) {
          const result = await request<{ destination: Destination }>(`/api/admin/destinations/${encodeURIComponent(editingRow.id)}`, "PATCH", { label: draft.label, maxMinutes: draft.maxMinutes });
          resource.setData(current => current ? { ...current, destinations: current.destinations.map(item => item.id === editingRow.id ? result.destination : item) } : current);
          return draft;
        }
        try {
          const result = await request<{ destination: Destination }>("/api/admin/destinations", "POST", draft);
          resource.setData(current => current ? { ...current, destinations: [...current.destinations, result.destination].sort((a, b) => a.label.localeCompare(b.label)) } : current);
          return draft;
        } catch (failure) {
          if (failure instanceof ApiError && failure.code === "destination_exists") throw new ApiError(400, "invalid_request", [{ path: "e164", message: "This number is already on the list." }]);
          if (failure instanceof ApiError && failure.code === "own_number") throw new ApiError(400, "invalid_request", [{ path: "e164", message: "This is one of your own numbers. Pass the call to the queue instead." }]);
          throw failure;
        }
      }}>{(draft, set) => <>
      <Field name="label" label="Name" hint="What your team sees, for example “Billing partner”.">{props => <input {...props} className="fx-input" required maxLength={80} autoComplete="off" value={draft.label} onChange={e => set({ ...draft, label: e.target.value })} />}</Field>
      {!editingRow && <Field name="e164" label="Phone number" hint={typedNumberHint(resource.data?.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" value={draft.e164} onChange={e => set({ ...draft, e164: e.target.value })} />}</Field>}
      <Field name="maxMinutes" label="Time limit (minutes)" width="short" hint="1 to 120 minutes. Default 30. Then the outside call ends and the caller goes back into the queue.">{props => <input {...props} className="fx-input" type="number" min={1} max={120} required value={draft.maxMinutes} onChange={e => set({ ...draft, maxMinutes: e.target.valueAsNumber })} />}</Field>
    </>}</EditorDialog>
  </>;
}
