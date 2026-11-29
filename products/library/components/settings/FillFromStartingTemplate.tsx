"use client";

import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { fillSpacesOfTypeAction } from "@/app/(app)/spaces/actions";

/**
 * A type's spaces made before its starting template was named, or before a page was added to it (0062): a manager
 * adds what each one lacks, by key (else by title in the same place), to every space of the type they may edit.
 * Nothing in a space moves or is renamed. The card around it says so (the type's page).
 */
export function FillFromStartingTemplate({ typeKey }: { typeKey: string }) {
  return (
    <ActionForm action={fillSpacesOfTypeAction} onError={toastRefusal("Could not add what is missing.")} onSuccess={toastNotice} renderMessage={() => null}>
      <input type="hidden" name="key" value={typeKey} />
      <button type="submit" className="fx-btn">
        Add what is missing
      </button>
    </ActionForm>
  );
}
