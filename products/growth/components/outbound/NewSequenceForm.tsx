"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** The browser's zone goes with it, for people whose country has several zones or is not known. */
export function NewSequenceForm({ action, starters, chosen }: { action: Action; starters: Array<{ id: string; name: string; line: string; path: ReactNode }>; chosen: string }) {
  const [zone, setZone] = useState("UTC");
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"), []);
  return (
    <ActionForm action={action} messageAt="start" className="growth-stack">
      <div className="growth-stack growth-journey-new">
        <RadioCards
          name="starter"
          legend="Start from"
          defaultValue={chosen}
          options={starters.map((s) => ({
            value: s.id,
            label: s.name,
            description: (
              <span className="growth-stack-tight">
                <span>{s.line}</span>
                {s.path}
              </span>
            ),
          }))}
          className="growth-journey-starter-choices"
        />
        <div className="growth-new-finish">
          <Field label="Name it" hint="Only your team sees it.">
            <Input name="name" maxLength={120} placeholder={starters.find((s) => s.id === chosen)?.name ?? "Untitled sequence"} />
          </Field>
          <input type="hidden" name="timeZone" value={zone} />
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Creating the draft">
            Create the draft
          </SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}
