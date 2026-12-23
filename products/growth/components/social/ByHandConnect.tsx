"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Nothing is ever sent to it: at each post's time its person is told, posts it themself and marks it
 * posted.
 */
export function ByHandConnect({ networks, manage, connect }: { networks: Array<{ id: string; label: string }>; manage: boolean; connect: Run }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [network, setNetwork] = useState(networks[0]?.id ?? "other");
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        <Icon name="user" /> Post by hand
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>An account you post to by hand</DialogTitle>
          <DialogDescription className="growth-dialog-desc">Nothing is sent to it. At each post&apos;s time its person is told, posts it themself, and marks it posted.</DialogDescription>
          <ActionForm
            action={connect}
            onSuccess={(state) => {
              setOpen(false);
              if (state.notice) toast(state.notice, { tone: "success" });
              router.refresh();
            }}
            footer={
              <FormActions>
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding…">
                  Add it
                </SubmitButton>
              </FormActions>
            }
          >
            <div className="growth-stack">
              {manage ? (
                <Field label="For whom">
                  <Select name="whose" defaultValue="company">
                    <option value="company">For the company</option>
                    <option value="own">For you</option>
                  </Select>
                </Field>
              ) : (
                <input type="hidden" name="whose" value="own" />
              )}
              <Field label="Network">
                <Select name="network" value={network} onChange={(e) => setNetwork(e.currentTarget.value)}>
                  {networks.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
                </Select>
              </Field>
              {network === "other" ? (
                <Field label="Its name" hint="Such as Snapchat or Nextdoor.">
                  <Input name="network_name" required maxLength={60} />
                </Field>
              ) : null}
              <Field label="The account" hint="Its name or handle, as people know it.">
                <Input name="handle" required maxLength={200} autoComplete="off" />
              </Field>
              <Field label="Its page" hint="Optional: an https address.">
                <Input name="profile_url" type="url" inputMode="url" placeholder="https://" spellCheck={false} />
              </Field>
            </div>
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}
