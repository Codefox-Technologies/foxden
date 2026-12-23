"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { GUIDE_LIMITS } from "@/lib/guides/words";

export function NewGuideButton({ action }: { action: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="primary" onClick={() => setOpen(true)}>
        <Icon name="plus" /> New guide
      </Button>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>New guide</DialogTitle>
        <DialogDescription>Next you give it its file and its words. It takes requests once it has a file.</DialogDescription>
        <div className="growth-dialog-body">
          <ActionForm
            action={action}
            messageAt="end"
            footer={
              <FormActions>
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Making it…">
                  Make the guide
                </SubmitButton>
              </FormActions>
            }
          >
            <div className="growth-stack">
              <Field label="Guide's name" required hint="Only your team sees it. Such as Racking guide 2027.">
                <Input name="name" maxLength={GUIDE_LIMITS.name} data-autofocus="" />
              </Field>
              <Field label="Title" required hint="What people read first, wherever it is offered. Such as The 2027 racking guide.">
                <Input name="title" maxLength={GUIDE_LIMITS.title} />
              </Field>
            </div>
          </ActionForm>
        </div>
      </DialogContent>
    </Dialog>
  );
}
