"use client";

import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { HEAD } from "@/lib/brand/head";

export function CompanyNameForm({ name, max, action }: { name: string; max: number; action: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  return (
    <ActionForm action={action} messageAt="end" footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }>
      <Field label="Company name" hint={`How ${HEAD.name} names your company. Blank uses the app's own name.`}>
        <Input name="name" defaultValue={name} maxLength={max} autoComplete="organization" />
      </Field>
    </ActionForm>
  );
}
