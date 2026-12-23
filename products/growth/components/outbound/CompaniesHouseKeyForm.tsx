"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";

type FormRun = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** Kept sealed, never shown again, entered here only: a key never passes through a tool. */
export function CompaniesHouseKeyForm({ set, remove, kept }: { set: FormRun; remove: FormRun; kept: boolean }) {
  return (
    <div className="growth-stack">
      <ActionForm
        action={set}
        footer={
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
              {kept ? "Replace the key" : "Save the key"}
            </SubmitButton>
          </FormActions>
        }
      >
        <Field label={kept ? "A new key" : "Your Companies House API key"} hint="From your account on the Companies House developer site. It is kept sealed and never shown again.">
          <Input name="key" type="password" autoComplete="off" required minLength={20} maxLength={80} />
        </Field>
      </ActionForm>
      {kept ? (
        <ActionForm
          action={remove}
          footer={
            <FormActions>
              <SubmitButton className={buttonClass({ variant: "ghost" })} pendingLabel="Removing…">
                Remove the key
              </SubmitButton>
            </FormActions>
          }
        />
      ) : null}
    </div>
  );
}
