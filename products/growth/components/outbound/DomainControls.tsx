"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";

type Run = () => Promise<ActionState>;
type FormRun = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** The selector is asked only when the mail is not signed by Google or Microsoft. */
export function AddDomainForm({ add, primary = true }: { add: FormRun; primary?: boolean }) {
  return (
    <ActionForm action={add} footer={
      <FormActions>
        <SubmitButton className={buttonClass({ variant: primary ? "primary" : "secondary" })} pendingLabel="Adding…">
          <Icon name="plus" /> Add the domain
        </SubmitButton>
      </FormActions>
    }>
      <div className="growth-columns">
        <Field label="The domain you bought for outreach" hint="Such as yourcompany-mail.com. It is checked the moment it is added.">
          <Input name="domain" placeholder="yourcompany-mail.com" required maxLength={253} />
        </Field>
        <Field label="Its DKIM selector, if it is not Google's or Microsoft's" hint="Leave blank to try google, selector1 and selector2.">
          <Input name="dkim_selector" placeholder="s1" maxLength={63} />
        </Field>
      </div>
    </ActionForm>
  );
}

/** Drawn when no known selector had a key. */
export function SelectorForm({ check }: { check: FormRun }) {
  return (
    <ActionForm action={check} footer={
      <FormActions>
        <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Checking…">
          Check with this selector
        </SubmitButton>
      </FormActions>
    }>
      <Field label="The selector its mail is signed with" hint="Your mail service names it, such as s1 or k1.">
        <Input name="dkim_selector" placeholder="s1" maxLength={63} required />
      </Field>
    </ActionForm>
  );
}

export interface DomainMenu {
  domain: string;
  manager: boolean;
  check: Run;
  remove: Run;
}

/** Check again is anyone's; Remove is a manager's, asked first. */
export function DomainRowActions({ menu }: { menu: DomainMenu }) {
  return (
    <RowActions
      label={`Actions for ${menu.domain}`}
      actions={[
        { label: "Check again", icon: <Icon name="refresh-cw" />, run: menu.check, done: `${menu.domain} checked` },
        {
          label: "Remove",
          icon: <Icon name="trash-2" />,
          hidden: !menu.manager,
          tone: "danger",
          confirm: { title: `Remove ${menu.domain}?`, message: "Refused while a mailbox is still on it. What it sent keeps its name.", confirmLabel: "Remove" },
          run: menu.remove,
          done: `${menu.domain} removed`,
        },
      ]}
    />
  );
}
