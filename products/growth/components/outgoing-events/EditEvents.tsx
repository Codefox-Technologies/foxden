"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CheckboxGroup, RadioCards } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { EVENTS_COPY, PERSON_WORDS } from "@/lib/outgoing-events/words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** A channel sees a webhook's only types greyed, with why. */
export interface EventGroupChoice {
  legend: string;
  options: Array<{ value: string; label: string; description: string; disabled: boolean; names: boolean }>;
}

/**
 * For a person who can manage Growth (never an agent). The form carries the fingerprint of what it drew,
 * so a save after the catalogue changed under it is refused.
 */
export function EditEvents({ action, groups, chosen, carriesEmail, cap, fingerprint, host }: { action: Run; groups: EventGroupChoice[]; chosen: string[]; carriesEmail: boolean; cap: number; fingerprint: string; host: string }) {
  const [picked, setPicked] = useState<string[]>(chosen);
  const [person, setPerson] = useState(carriesEmail ? "id_and_email" : "id");
  const names = new Set(groups.flatMap((g) => g.options.filter((o) => o.names).map((o) => o.value)));
  const goesWith = person === "id_and_email" && picked.some((t) => names.has(t));
  return (
    <ActionForm
      action={action}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
            {EVENTS_COPY.save}
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <input type="hidden" name="fingerprint" value={fingerprint} />
        {groups.map((g) => (
          <CheckboxGroup
            key={g.legend}
            legend={g.legend}
            name="types"
            value={picked.filter((t) => g.options.some((o) => o.value === t))}
            onValueChange={(next) => setPicked([...picked.filter((t) => !g.options.some((o) => o.value === t)), ...next])}
            options={g.options.map((o) => ({ value: o.value, label: o.label, description: o.disabled ? EVENTS_COPY.onlyWebhook : o.description, disabled: o.disabled }))}
          />
        ))}
        <RadioCards
          legend={PERSON_WORDS.legend}
          hint={PERSON_WORDS.copyNote}
          name="person"
          value={person}
          onValueChange={setPerson}
          options={[
            { value: "id", label: PERSON_WORDS.id.label, description: PERSON_WORDS.id.hint },
            { value: "id_and_email", label: PERSON_WORDS.idAndEmail.label, description: PERSON_WORDS.idAndEmail.hint },
          ]}
        />
        <Field label={EVENTS_COPY.limit} hint={EVENTS_COPY.limitHint}>
          <Input name="cap" type="number" inputMode="numeric" min={1000} max={500000} step={1000} defaultValue={String(cap)} />
        </Field>
        {goesWith ? <Alert tone="info">{EVENTS_COPY.goesWith(host)}</Alert> : null}
      </div>
    </ActionForm>
  );
}
