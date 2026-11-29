"use client";

import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import {
  ORGANIZATION_COPY,
  VISIBILITY_COPY,
  VISIBILITY_ORDER,
  type Visibility,
} from "@codefox/shared/access";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { FormActions } from "@/packages/brand/react/Form";
import { setDefaultSharingAction } from "../actions";
import { formMessage } from "../form-message";
import s from "../settings.module.css";

/**
 * Where a new document starts on the ladder: the three levels with who each one
 * reaches, so the choice says what it does.
 *
 * A form post rather than an optimistic control, unlike the per-document one:
 * this decides what happens to everybody's future documents, and a deliberate
 * Save is the right weight for that.
 */
export default function DefaultSharingForm({ value }: { value: Visibility }) {
  return (
    <ActionForm
      action={guard("Could not save the default sharing", setDefaultSharingAction)}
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
      <RadioGroup
        label={ORGANIZATION_COPY.defaultSharingLabel}
        name="defaultSharing"
        defaultValue={value}
        options={VISIBILITY_ORDER.map((v) => ({
          value: v,
          label: VISIBILITY_COPY[v].label,
          description: VISIBILITY_COPY[v].audience,
        }))}
      />
    </ActionForm>
  );
}
