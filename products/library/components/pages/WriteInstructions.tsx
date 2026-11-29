"use client";

import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { writeInstructionsAction } from "./instructions-actions";

/** The button that gives a space its own instructions for agents, from the starter, and opens the page (Page summaries). */
export function WriteInstructions({ spaceId, label }: { spaceId: string; label: string }) {
  return (
    <ActionForm action={writeInstructionsAction} onError={toastRefusal("Could not start the instructions.")} renderMessage={() => null} className="lib-row">
      <input type="hidden" name="spaceId" value={spaceId} />
      <SubmitButton className="fx-btn fx-btn-sm" pendingLabel={label}>{label}</SubmitButton>
    </ActionForm>
  );
}
