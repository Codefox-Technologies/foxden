"use client";

import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastError } from "@/packages/brand/react/Toaster";
import { addStarterTemplatesAction } from "./actions";

const list = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]);

/**
 * Settings, Templates: the starter templates (lib/templates/starters.ts) the organisation has not got, and the space
 * types with no instructions for agents, which an admin sets up in one step. A fresh install has it all; an organisation
 * made before the starters shipped gets them only from here.
 */
export function StarterTemplatesForm({ missing, bare }: { missing: string[]; bare: string[] }) {
  return (
    <ActionForm action={addStarterTemplatesAction} className="lib-stack lib-settings-form" onError={(s) => toastError("The starter templates were not added", new Error(s.error))}>
      {missing.length > 0 && (
        <p className="fx-hint">
          Vulpes ships six templates in the shape agents keep well: a summary on top, a dated timeline below and a source on each claim. Not here yet:{" "}
          {missing.join(", ")}. They go in a space named Templates, which every member can open.
        </p>
      )}
      {bare.length > 0 && (
        <p className="fx-hint">
          No instructions for agents yet in {list(bare)}. Each will follow Instructions for agents, read by agents before they write in any of its spaces, until a space has a page of its own.
        </p>
      )}
      <div>
        <button type="submit" className="fx-btn">
          {missing.length > 0 ? "Add the starter templates" : "Give them Instructions for agents"}
        </button>
      </div>
    </ActionForm>
  );
}
