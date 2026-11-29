"use client";

import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { MEMBERSHIP_COPY, ROLES, ROLE_COPY } from "@codefox/shared/access";
import { Select } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { inviteUserAction } from "../actions";
import { formMessage } from "../form-message";
import s from "../settings.module.css";

/** Email an invite link. Refusals (duplicate address, bad input) are said above the button. */
export default function InviteUserForm() {
  return (
    <ActionForm
      action={guard("Could not send the invite", inviteUserAction)}
      className={s.fields}
      messageAt="end"
      renderMessage={formMessage}
      footer={
        <FormActions className={s.actions}>
          <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Sending…">
            {MEMBERSHIP_COPY.inviteSubmit}
          </SubmitButton>
        </FormActions>
      }
    >
      <Field className={s.field} label={MEMBERSHIP_COPY.inviteEmailLabel} required>
        <Input name="email" type="email" autoComplete="off" />
      </Field>
      {/* The role is decided here, one act instead of two (invite, wait,
          promote), which is what Arctic and Fennec both do. */}
      <Field className={s.short} label={MEMBERSHIP_COPY.inviteRoleLabel}>
        <Select name="role" defaultValue="member">
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_COPY[r].label}
            </option>
          ))}
        </Select>
      </Field>
    </ActionForm>
  );
}
