"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { CheckboxGroup } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { useRouter } from "next/navigation";
import type { OutreachBouncePause, OutreachWindow } from "@/lib/db/schema";

type FormRun = (prev: ActionState, form: FormData) => Promise<ActionState>;

const DAYS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "mon", label: "Mon" },
  { value: "tue", label: "Tue" },
  { value: "wed", label: "Wed" },
  { value: "thu", label: "Thu" },
  { value: "fri", label: "Fri" },
  { value: "sat", label: "Sat" },
  { value: "sun", label: "Sun" },
];

const gapWords = (s: number) => (s % 60 === 0 ? `${s / 60} minutes` : `${s} seconds`);

export function PaceForm({ settings, save }: { settings: { rampStart: number; rampStep: number; ceiling: number; gapMinSeconds: number; gapMaxSeconds: number; window: OutreachWindow; bouncePause: OutreachBouncePause }; save: FormRun }) {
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
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <div className="growth-columns">
          <Field label="The first week's daily limit" hint="A new mailbox sends no more than this a day in its first week.">
            <Input name="ramp_start" defaultValue={String(settings.rampStart)} inputMode="numeric" maxLength={3} />
          </Field>
          <Field label="The weekly rise" hint="How much the daily limit rises each week a mailbox stays healthy.">
            <Input name="ramp_step" defaultValue={String(settings.rampStep)} inputMode="numeric" maxLength={2} />
          </Field>
          <Field label="The ceiling" hint="The most any mailbox sends in a day, whatever its ramp.">
            <Input name="ceiling" defaultValue={String(settings.ceiling)} inputMode="numeric" maxLength={3} />
          </Field>
        </div>
        <div className="growth-columns">
          <Field label="The shortest gap between two sends" hint={`Now ${gapWords(settings.gapMinSeconds)}. A random gap inside the range spaces one mailbox's mail out.`}>
            <Input name="gap_min_seconds" defaultValue={String(settings.gapMinSeconds)} inputMode="numeric" maxLength={4} />
          </Field>
          <Field label="The longest gap" hint={`Now ${gapWords(settings.gapMaxSeconds)}.`}>
            <Input name="gap_max_seconds" defaultValue={String(settings.gapMaxSeconds)} inputMode="numeric" maxLength={4} />
          </Field>
        </div>
        <CheckboxGroup
          label="The sending window's days"
          hint="Mail goes only on these days, inside the hours below, in each person's own zone."
          name="window_days"
          defaultValue={settings.window.days}
          orientation="horizontal"
          options={DAYS}
        />
        <div className="growth-columns">
          <Field label="From" hint="Such as 08:00.">
            <Input name="window_from" defaultValue={settings.window.from} maxLength={5} inputMode="numeric" />
          </Field>
          <Field label="To" hint="Such as 17:30.">
            <Input name="window_to" defaultValue={settings.window.to} maxLength={5} inputMode="numeric" />
          </Field>
        </div>
        <p className="growth-muted">A mailbox pauses itself on hard bounces: set how many, over how many of its last sends, and how many in one day.</p>
        <div className="growth-columns">
          <Field label="Looked back over" hint="How many of its last sends the count looks at.">
            <Input name="bounce_of_last" defaultValue={String(settings.bouncePause.of_last)} inputMode="numeric" maxLength={3} />
          </Field>
          <Field label="Hard bounces in that look-back" hint="This many pauses the mailbox.">
            <Input name="bounce_hard" defaultValue={String(settings.bouncePause.hard)} inputMode="numeric" maxLength={2} />
          </Field>
          <Field label="Hard bounces in one day" hint="This many in a UTC day pauses the mailbox.">
            <Input name="bounce_per_day" defaultValue={String(settings.bouncePause.per_day)} inputMode="numeric" maxLength={2} />
          </Field>
        </div>
      </div>
    </ActionForm>
  );
}
