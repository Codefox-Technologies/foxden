"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { SuiteManagedRow } from "@/packages/brand/react/Frame";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Textarea } from "@/packages/brand/react/inputs";
import { HEAD } from "@/lib/brand/head";

export const REFUSE_WORDS = {
  label: "Refuse to send without a postal address",
  description: "Off, a single email or journey email without one still goes, and Before it goes says so. On, nothing goes until the address is set.",
  on: "Nothing is sent until the address is set: this workspace refuses to send without one.",
  off: "Emails still go without an address; Before it goes says so.",
} as const;

/** While Foxden Admin is connected (`admin`) the address is set there; the switch stays this app's. */
export function PostalAddress({ address, refuse, canChange, max, lines, action, admin }: { address: string; refuse: boolean; canChange: boolean; max: number; lines: number; action: (prev: ActionState, form: FormData) => Promise<ActionState>; admin: { href: string | null; kept: boolean } | null }) {
  if (!canChange) {
    return (
      <div className="growth-stack-tight">
        {address ? (
          <address className="growth-stack-tight growth-address">
            {address.split("\n").map((line) => (
              <span key={line}>{line}</span>
            ))}
          </address>
        ) : (
          <p className="growth-muted">{admin ? "No address yet. It is set in Foxden Admin, on Company." : `No address yet. A person who can manage ${HEAD.name} adds it.`}</p>
        )}
        {address ? null : <p className="growth-muted">{refuse ? REFUSE_WORDS.on : REFUSE_WORDS.off}</p>}
      </div>
    );
  }
  return (
    <ActionForm
      action={action}
      messageAt="end"
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        {admin ? (
          <SuiteManagedRow
            label="Address"
            where="Foxden Admin"
            href={admin.href}
            hint={admin.kept ? `Kept here until Foxden Admin has one. Set it there, on Company, for every app.` : "Set in Foxden Admin, on Company, for every app."}
            value={address ? <span className="growth-address-lines">{address}</span> : "Not set"}
          />
        ) : (
          <Field label="Address" hint={`One line per line of the address, up to ${lines}. It is printed as you write it.`}>
            <Textarea name="address" defaultValue={address} rows={4} maxLength={max} autoComplete="street-address" />
          </Field>
        )}
        <input type="hidden" name="refuse" value="off" />
        <Switch name="refuse" value="on" defaultChecked={refuse} label={REFUSE_WORDS.label} description={REFUSE_WORDS.description} />
      </div>
    </ActionForm>
  );
}
