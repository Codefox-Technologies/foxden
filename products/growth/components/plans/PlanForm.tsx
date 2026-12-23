"use client";

import { useState, type FormEvent } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { DatePicker } from "@/packages/brand/react/DateField";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions, FormGrid } from "@/packages/brand/react/FormLayout";
import { Input, NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { Picker } from "@/packages/brand/react/Picker";
import { toast } from "@/packages/brand/react/Toaster";
import type { PlanGoalKind } from "@/lib/db/schema";
import { GOAL_WORDS, PLAN_LIMITS, PLAN_REFUSE, PLANS_COPY } from "@/lib/plans/words";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface PlanFormStart {
  name: string;
  brief: string;
  goalKind: PlanGoalKind;
  /** A count, or currency units for a revenue goal. */
  goalTarget: string;
  startsOn: string;
  endsOn: string;
  ownerId: string;
  /** Whole units, or "" for none. */
  budget: string;
  currency: string;
}

const W = PLANS_COPY.form;

interface PlanFormProps {
  action: Action;
  start: PlanFormStart;
  owners: Array<{ id: string; name: string; email: string }>;
  goalKinds: readonly PlanGoalKind[];
  money: boolean;
  quiet?: boolean;
}

export function PlanDialog(props: PlanFormProps) {
  const [open, setOpen] = useState(false);
  const isNew = !props.start.name;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant={isNew && !props.quiet ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        {isNew ? W.newTitle : PLANS_COPY.record.edit}
      </Button>
      <DialogContent closeLabel="Close">
        <DialogTitle>{isNew ? W.newTitle : W.editTitle(props.start.name)}</DialogTitle>
        <DialogDescription>{W.newDescription}</DialogDescription>
        <div className="growth-dialog-body">
          <PlanForm {...props} submitLabel={isNew ? W.make : W.save} pendingLabel={isNew ? W.making : W.saving} onDone={() => setOpen(false)} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The budget and the currency are drawn only for a viewer who sees money; the goal only when `goalKinds`
 * is not empty (a revenue goal is money too). A field the form does not draw is not sent, so it keeps
 * its value.
 */
function PlanForm({ action, start, owners, goalKinds, money, submitLabel, pendingLabel, onDone }: PlanFormProps & { submitLabel: string; pendingLabel: string; onDone: () => void }) {
  const [goal, setGoal] = useState<PlanGoalKind>(start.goalKind);
  const [owner, setOwner] = useState(start.ownerId);
  // Said under its field in the plan's own words: the form skips the browser's own checks.
  const [missing, setMissing] = useState<{ name?: string; target?: string }>({});
  const check = (e: FormEvent<HTMLFormElement>) => {
    const data = new FormData(e.currentTarget);
    const found = {
      name: String(data.get("name") ?? "").trim() ? undefined : W.nameMissing,
      target: goal === "none" || Number(data.get("goalTarget")) >= 1 ? undefined : PLAN_REFUSE.goalTarget,
    };
    setMissing(found);
    if (found.name || found.target) {
      e.preventDefault();
      e.currentTarget.querySelector<HTMLElement>(found.name ? "[name=name]" : "[name=goalTarget]")?.focus();
    }
  };
  const typed = (field: "name" | "target") => () => {
    if (missing[field]) setMissing((m) => ({ ...m, [field]: undefined }));
  };
  return (
    <ActionForm action={action} messageAt="start" className="growth-stack growth-plan-form" noValidate onSubmit={check} onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        onDone();
      }}>
      <Field label={W.name} hint={W.nameHint} required error={missing.name}>
        <Input name="name" defaultValue={start.name} maxLength={PLAN_LIMITS.name} aria-required="true" onChange={typed("name")} />
      </Field>
      {goalKinds.length ? (
        <FormGrid>
          <Field label={W.goal} hint={W.goalHint}>
            <Select name="goalKind" defaultValue={start.goalKind} search={false} onChange={(e) => setGoal(e.currentTarget.value as PlanGoalKind)}>
              {goalKinds.map((k) => (
                <option key={k} value={k}>
                  {GOAL_WORDS[k].name}
                </option>
              ))}
            </Select>
          </Field>
          {goal !== "none" ? (
            <Field label={W.target} hint={W.targetHint} required error={missing.target}>
              <NumberInput key={goal} name="goalTarget" defaultValue={goal === start.goalKind ? start.goalTarget : ""} min={1} step={1} aria-required="true" onChange={typed("target")} />
            </Field>
          ) : null}
        </FormGrid>
      ) : null}
      <FormGrid>
        <DatePicker name="startsOn" label={W.startsOn} defaultValue={start.startsOn} clearable />
        <DatePicker name="endsOn" label={W.endsOn} defaultValue={start.endsOn} clearable />
      </FormGrid>
      <Field label={W.owner} hint={W.ownerHint}>
        <Picker value={owner} onValueChange={setOwner} options={owners.map((o) => ({ value: o.id, label: o.name || o.email, hint: o.email }))} search={owners.length > 8} clearLabel={W.noOwner} placeholder={W.choosePerson} />
      </Field>
      <input type="hidden" name="ownerId" value={owner} />
      {money ? (
        <FormGrid>
          <Field label={W.budget} hint={W.budgetHint}>
            <Input name="budget" defaultValue={start.budget} inputMode="decimal" />
          </Field>
          <Field label={W.currency} hint={W.currencyHint}>
            <Input name="currency" defaultValue={start.currency} maxLength={3} autoCapitalize="characters" />
          </Field>
        </FormGrid>
      ) : null}
      <Field label={W.brief} hint={W.briefHint}>
        <Textarea name="brief" defaultValue={start.brief} maxLength={PLAN_LIMITS.brief} rows={4} />
      </Field>
      <FormActions>
        <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel={pendingLabel}>
          {submitLabel}
        </SubmitButton>
        <DialogClose className={buttonClass({ variant: "ghost" })}>Cancel</DialogClose>
      </FormActions>
    </ActionForm>
  );
}
