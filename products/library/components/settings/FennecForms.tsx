"use client";

import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { Field, Select } from "@/packages/brand/react/controls";
import { makeSpacesForCompaniesAction, setFennecManagerAction } from "@/app/(app)/settings/fennec-actions";

/** Who manages a space Fennec's events make: a person here, or the first manager. */
export function FennecManagerForm({ people, chosenId, fallbackName, plural }: { people: Array<{ id: string; name: string; email: string }>; chosenId: string | null; fallbackName: string | null; plural: string | null }) {
  return (
    <ActionForm action={setFennecManagerAction} onError={toastRefusal("Could not save who manages them.")} onSuccess={toastNotice} renderMessage={() => null} className="lib-inline-form">
      <Field label={plural ? `Who manages a new space in ${plural}` : "Who manages a space Fennec makes"} hint="Spaces already made keep their manager.">
        <Select name="managerId" defaultValue={chosenId ?? ""} search={people.length > 8}>
          <option value="">{fallbackName ? `The first manager (${fallbackName})` : "The first manager"}</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>{`${p.name} (${p.email})`}</option>
          ))}
        </Select>
      </Field>
      <button type="submit" className="fx-btn">Save</button>
    </ActionForm>
  );
}

/** A space for each company Fennec named before a type was linked to its companies (`makeSpacesForNamedCompanies`). */
export function MakeCompanySpacesForm({ count, plural }: { count: number; plural: string }) {
  return (
    <ActionForm action={makeSpacesForCompaniesAction} onError={toastRefusal("Could not make the spaces.")} className="lib-inline-form">
      <p className="fx-hint">
        Fennec has named {count} {count === 1 ? "company" : "companies"} with no space in {plural} yet.
      </p>
      <button type="submit" className="fx-btn">{`Make ${count === 1 ? "its space" : `their ${count} spaces`}`}</button>
    </ActionForm>
  );
}
