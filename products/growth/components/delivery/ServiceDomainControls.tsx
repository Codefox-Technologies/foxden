"use client";

import { useRouter } from "next/navigation";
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
import { toast } from "@/packages/brand/react/Toaster";
import { ActionButton } from "./ServiceControls";
import { HEAD } from "@/lib/brand/head";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function ServiceDomainControls({ domain, service, check, askSelector, selector }: { domain: string; service: string; check: Run; askSelector: boolean; selector: string | null }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <div className="growth-actions">
      <ActionButton action={check} label="Check again" pending="Checking…" icon="refresh-cw" />
      {askSelector ? (
        <>
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            <Icon name="pencil-line" /> DKIM selector
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent size="md" closeLabel="Close">
              <DialogTitle>{`DKIM selector for ${domain}`}</DialogTitle>
              <DialogDescription className="growth-dialog-desc">{`The name ${service} signs ${domain} with. ${HEAD.name} looks the key up under it and checks the domain again.`}</DialogDescription>
              <ActionForm
                action={check}
                closeDialogOnSuccess
                onSuccess={(state) => {
                  toast(state.notice ?? "Saved", { tone: "success" });
                  router.refresh();
                }}
                footer={
                  <FormActions>
                    <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                      Cancel
                    </Button>
                    <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Checking…">
                      Save and check
                    </SubmitButton>
                  </FormActions>
                }
              >
                <Field label="DKIM selector" hint="Leave it empty to clear it.">
                  <Input name="dkimSelector" maxLength={63} defaultValue={selector ?? ""} autoComplete="off" spellCheck={false} />
                </Field>
              </ActionForm>
            </DialogContent>
          </Dialog>
        </>
      ) : null}
    </div>
  );
}
