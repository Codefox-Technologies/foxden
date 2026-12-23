"use client";

import { useRef } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { toast } from "@/packages/brand/react/Toaster";
import { HANDOVER_COPY } from "@/lib/outbound/words";

type Run = (prev: ActionState) => Promise<ActionState>;

/** It cannot be undone. */
export function HandoverForm({ handOver }: { handOver: Run }) {
  const router = useRouter();
  const confirm = useConfirm();
  const asked = useRef(false);
  return (
    <ActionForm
      action={handOver}
      onSuccess={(state) => {
        toast(state.notice ?? HANDOVER_COPY.queued, { tone: "success" });
        router.refresh();
      }}
      onSubmit={(event) => {
        if (asked.current) return;
        event.preventDefault();
        const form = event.currentTarget;
        void confirm({ title: HANDOVER_COPY.confirm, message: HANDOVER_COPY.what, confirmLabel: HANDOVER_COPY.button, cancelLabel: "Not now", tone: "danger" }).then((ok) => {
          if (!ok) return;
          asked.current = true;
          form.requestSubmit();
          asked.current = false;
        });
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Handing over…">
            {HANDOVER_COPY.button}
          </SubmitButton>
        </FormActions>
      }
    />
  );
}
