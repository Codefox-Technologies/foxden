"use client";

import { useEffect, useState } from "react";
import { Field, Select } from "@/packages/brand/react/controls";
import { toastError } from "@/packages/brand/react/Toaster";
import type { Offered, TemplateListing } from "@/lib/templates/list";
import { templatesForAction } from "./actions";

/**
 * "Start from" in the New page dialog (design §7.2): a blank page, or one of the templates the space
 * offers, its own and (where its managers allow) the organisation's, only those its person can read.
 * Asked for as the dialog opens; where there are none it draws nothing, so the dialog is as it was.
 * The chosen template's id posts as `template` (components/templates/actions.ts `newPageAction`).
 */
export function TemplatePicker({ spaceId, onPick }: { spaceId: string; onPick: (template: TemplateListing | null) => void }) {
  const [offered, setOffered] = useState<Offered | null>(null);
  useEffect(() => {
    let current = true;
    // Asked because New page was opened: a failure is said (the dialog still makes a blank page).
    void templatesForAction(spaceId).then(
      (answer) => {
        if (!current) return;
        if ("own" in answer) setOffered(answer);
        else toastError("Could not list the templates", new Error(answer.error));
      },
      (error) => current && toastError("Could not list the templates", error),
    );
    return () => {
      current = false;
    };
  }, [spaceId]);
  if (!offered || (!offered.own.length && !offered.organisation.length)) return null;
  const all = [...offered.own, ...offered.organisation];
  return (
    <Field label="Start from" hint="A template comes with every page inside it, its files and PDFs among them.">
      <Select name="template" defaultValue="" onChange={(e) => onPick(all.find((t) => t.id === e.currentTarget.value) ?? null)}>
        <option value="">A blank page</option>
        {offered.own.length > 0 && (
          <optgroup label="This space's templates">
            {offered.own.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </optgroup>
        )}
        {offered.organisation.length > 0 && (
          <optgroup label="The organisation's templates">
            {offered.organisation.map((t) => <option key={t.id} value={t.id}>{`${t.title} (${t.spaceName})`}</option>)}
          </optgroup>
        )}
      </Select>
    </Field>
  );
}
