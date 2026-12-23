"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { toast } from "@/packages/brand/react/Toaster";

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function FormDialog({
  title,
  description,
  submit,
  action,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  description: string;
  submit: string;
  action: FormAction;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">{description}</DialogDescription>
        <ActionForm
          action={action}
          closeDialogOnSuccess
          onSuccess={(state) => toast(state.notice ?? "Saved", { tone: "success" })}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                {submit}
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">{children}</div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
