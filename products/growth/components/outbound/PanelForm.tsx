"use client";

import { useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function PanelForm({ action, submit, pending, children, secondary, confirm: ask, className }: { action: Run; submit: string; pending: string; children?: ReactNode; secondary?: boolean; confirm?: string; className?: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const asked = useRef(false);
  return (
    <ActionForm
      action={action}
      className={className}
      onSubmit={(event) => {
        if (!ask || asked.current) {
          asked.current = false;
          return;
        }
        event.preventDefault();
        const form = event.currentTarget;
        // The question is the dialog's title; what follows it says what the press does.
        const [title, ...said] = ask.split(/(?<=\?)\s+/);
        void confirm({ title: title!, message: said.join(" ") || undefined, confirmLabel: submit, cancelLabel: "Not yet" }).then((ok) => {
          if (!ok) return;
          asked.current = true;
          form.requestSubmit();
        });
      }}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: secondary ? "secondary" : "primary" })} pendingLabel={pending}>
            {submit}
          </SubmitButton>
        </FormActions>
      }
    >
      {children}
    </ActionForm>
  );
}
