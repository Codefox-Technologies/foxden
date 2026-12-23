"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";

export function AddCost({ action, channels, currencies, campaigns, thisMonth }: { action: (prev: ActionState, form: FormData) => Promise<ActionState>; channels: Array<{ id: string; name: string }>; currencies: string[]; campaigns: Array<{ slug: string; label: string }>; thisMonth: string }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Icon name="plus" /> Add a cost
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Add a cost</DialogTitle>
          <DialogDescription>What was spent in a month. Results shares it by days into each period.</DialogDescription>
          <ActionForm
            action={action}
            onSuccess={(s) => {
              toast(s.notice ?? "Added", { tone: "success" });
              setOpen(false);
              router.refresh();
            }}
          >
            <div className="growth-stack">
              <Field label="Month" required>
                <Input type="month" name="month" defaultValue={thisMonth} required />
              </Field>
              <div className="growth-rv-amount">
                <Field label="Amount" required>
                  <Input name="amount" inputMode="decimal" placeholder="2,160" required />
                </Field>
                <Field label="Currency" required>
                  <Select name="currency" defaultValue={currencies[0]} search={false}>
                    {currencies.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label="Channel" required>
                <Select name="channel_id" search={false}>
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Campaign" hint="Optional">
                <Select name="campaign" defaultValue="" search={campaigns.length > 7}>
                  <option value="">None</option>
                  {campaigns.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Note" hint="Optional, at most 300 characters">
                <Input name="note" maxLength={300} />
              </Field>
              <FormActions>
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Adding…">
                  Add the cost
                </SubmitButton>
              </FormActions>
            </div>
          </ActionForm>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RemoveCost({ remove, label }: { remove: () => Promise<{ error?: string }>; label: string }) {
  return (
    <RowActions
      label={`Actions for ${label}`}
      actions={[
        {
          label: "Remove",
          icon: <Icon name="trash-2" />,
          tone: "danger",
          confirm: { title: "Remove this cost?", message: "Results stops counting it in every period it covered.", confirmLabel: "Remove" },
          run: remove,
          done: "Cost removed",
        },
      ]}
    />
  );
}

/**
 * For a recorded cost on days ad spend already covers: count it as well (a different spend), or stop
 * counting it on top.
 */
export function CountWithAds({ label, run }: { label: string; run: () => Promise<ActionState> }) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <Button
      variant="ghost"
      size="sm"
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const done = await answerOf(run());
          toast(done.error ?? done.notice ?? "Done.", { tone: done.error ? "danger" : "success" });
          if (!done.error) router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      {label}
    </Button>
  );
}
