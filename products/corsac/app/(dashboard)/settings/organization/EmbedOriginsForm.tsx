"use client";

import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { ORGANIZATION_COPY } from "@codefox/shared/access";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Textarea } from "@/packages/brand/react/inputs";
import { setEmbedOriginsAction } from "../actions";
import { formMessage } from "../form-message";
import s from "../settings.module.css";

/**
 * The origins that may show the signing page inside their own app. One per
 * line; exact origins only, which the action enforces. Blank saves "nobody".
 */
export default function EmbedOriginsForm({ value }: { value: string[] }) {
  return (
    <ActionForm
      action={guard("Could not save the embedding origins", setEmbedOriginsAction)}
      className={s.fields}
      messageAt="end"
      renderMessage={formMessage}
      footer={
        <FormActions className={s.actions}>
          <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Saving…">
            {ORGANIZATION_COPY.save}
          </SubmitButton>
        </FormActions>
      }
    >
      <Field
        className={s.field}
        label="Allowed origins"
        hint="One per line, such as https://app.example.com. No wildcards; blank means no site may frame it."
      >
        <Textarea
          name="origins"
          rows={3}
          defaultValue={value.join("\n")}
          placeholder="https://app.example.com"
          spellCheck={false}
        />
      </Field>
    </ActionForm>
  );
}
