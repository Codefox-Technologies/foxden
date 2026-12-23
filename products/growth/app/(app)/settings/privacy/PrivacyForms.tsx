"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormDialog } from "@/components/settings/FormDialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function AgentHoldSetting({ action, on, label, offWords }: { action: Run; on: boolean; label: string; offWords: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Change
      </Button>
      <FormDialog title="Assistants" description="Whether what a tool asks to send or publish (an agent, or an assistant on a person's own connection) goes at once, or waits for a person." submit="Save" action={action} open={open} onOpenChange={setOpen}>
        <input type="hidden" name="on" value="off" />
        <Switch name="on" value="on" defaultChecked={on} label={label} description={offWords} />
      </FormDialog>
    </>
  );
}

/** Visits are kept 25 months at most, so both offer the same periods. */
const MONTHS = [1, 3, 6, 13, 25];

function MonthsField({ label, name, value }: { label: string; name: string; value: number | null }) {
  const offered = [...new Set([...MONTHS, ...(value === null ? [] : [value])])].sort((a, b) => a - b);
  return (
    <Field label={label}>
      <Select name={name} defaultValue={value === null ? "" : String(value)} search={false}>
        {offered.map((n) => (
          <option key={n} value={n}>
            {n === 1 ? "1 month" : `${n} months`}
          </option>
        ))}
        <option value="">Until deleted</option>
      </Select>
    </Field>
  );
}

export function KeepMonthsForm({ visits, opens, save }: { visits: number | null; opens: number | null; save: Run }) {
  const router = useRouter();
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack growth-field-column">
        <MonthsField label="Visits to your website" name="visits" value={visits} />
        <MonthsField label="Opens and clicks in email" name="opens" value={opens} />
      </div>
    </ActionForm>
  );
}
