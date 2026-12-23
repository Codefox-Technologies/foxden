"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { ListEditor } from "@/packages/brand/react/ListEditor";
import { SITE_COUNTING, SITE_LIMITS } from "@/lib/sites/words";
import "./sites.css";

/** A manager's. */
export function AddSite({ action, label = "Add a site", primary = true }: { action: (prev: ActionState, form: FormData) => Promise<ActionState>; label?: string; primary?: boolean }) {
  return (
    <Dialog>
      <DialogTrigger className={buttonClass({ variant: primary ? "primary" : "secondary" })}>
        <Icon name="plus" /> {label}
      </DialogTrigger>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>Add your website</DialogTitle>
        <DialogDescription>Its forms and guides show on the pages that carry its one line. You choose what it may show next.</DialogDescription>
        <ActionForm
          action={action}
          className="growth-stack"
          footer={
            <FormActions>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding it…">
                Add the site
              </SubmitButton>
            </FormActions>
          }
        >
          <Field label="Name" required hint="Only your team sees it, such as Our website.">
            <Input name="name" maxLength={SITE_LIMITS.name} data-autofocus="" />
          </Field>
          <ListEditor label="Its addresses" name="origins" defaultValue={[""]} max={SITE_LIMITS.origins} addLabel="Add an address" placeholder="https://www.example.com" />
          <p className="growth-muted growth-site-hint">The address only, with nothing after it. Add it with and without www if your website answers on both.</p>
          <Field label="Privacy notice" hint="The page visitors read when they give their address.">
            <Input name="privacyUrl" type="url" inputMode="url" placeholder="https://www.example.com/privacy" maxLength={SITE_LIMITS.privacy} />
          </Field>
          <Checkbox name="count" defaultChecked label={SITE_COUNTING.add} description={SITE_COUNTING.addLine} />
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
