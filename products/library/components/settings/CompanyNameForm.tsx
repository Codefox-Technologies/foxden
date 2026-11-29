"use client";

import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Field, Input } from "@/packages/brand/react/controls";
import { renameCompanyAction } from "@/app/(app)/settings/company-actions";
import { toastNotice, toastRefusal } from "./saved";

/** Settings, Company, on a Library running alone: the company's name, one field and its Save. */
export function CompanyNameForm({ name, max }: { name: string; max: number }) {
  return (
    <ActionForm action={renameCompanyAction} className="lib-inline-form" onError={toastRefusal("The company's name was not changed.")} onSuccess={toastNotice} renderMessage={() => null}>
      <Field label="Name">
        <Input name="name" defaultValue={name} required maxLength={max} autoComplete="organization" />
      </Field>
      <button type="submit" className="fx-btn">Save</button>
    </ActionForm>
  );
}
