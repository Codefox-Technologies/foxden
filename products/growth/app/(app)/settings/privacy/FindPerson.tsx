"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { PERSON_COPY } from "@/lib/compliance/people/copy";

export function FindPerson({ find, email = "", handles = "" }: { find: (prev: ActionState, form: FormData) => Promise<ActionState>; email?: string; handles?: string }) {
  return (
    <ActionForm
      action={find}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Finding…">
            {PERSON_COPY.find}
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <Field label={PERSON_COPY.email} hint={PERSON_COPY.emailHint} required>
          <Input name="email" type="email" required autoComplete="off" spellCheck={false} defaultValue={email} />
        </Field>
        <Field label={PERSON_COPY.handles} hint={PERSON_COPY.handlesHint}>
          <Textarea name="handles" rows={2} autoComplete="off" spellCheck={false} defaultValue={handles} />
        </Field>
      </div>
    </ActionForm>
  );
}
