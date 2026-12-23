"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { AI_COPY } from "@/lib/listening/ai-words";
import { SETTINGS_COPY } from "@/lib/listening/words";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/** The switch is drawn only while the gateway would serve tier `fast`. The limit is monthly, in USD. */
export function AiSettingsForm({ intents, aiOn, limitUsd, perItem, ready, save }: { intents: string[]; aiOn: boolean; limitUsd: string; perItem: number; ready: boolean; save: Run }) {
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
        {ready ? (
          <>
            <input type="hidden" name="ai_on_shown" value="1" />
            <Switch name="ai_on" defaultChecked={aiOn} label={SETTINGS_COPY.aiSwitch} />
          </>
        ) : null}
        <Field label="Intents" hint="Describe what the writer wants, one intent per line. Use up to 20 lines of 120 characters each. When AI reading is on, it picks the closest match, if any. Select which ones reach the inbox on each watch item.">
          <Textarea name="intents" defaultValue={intents.join("\n")} rows={4} placeholder={"Asking for a recommendation\nReporting a fault"} />
        </Field>
        <Field label={SETTINGS_COPY.aiLimit} hint={AI_COPY.limitHint}>
          <NumberInput name="ai_month_limit_usd" defaultValue={limitUsd} min={0} max={1000} step={0.5} unit="USD" />
        </Field>
        <Field label={SETTINGS_COPY.aiPerItem} hint={AI_COPY.perItemHint}>
          <NumberInput name="ai_daily_per_item" defaultValue={String(perItem)} min={1} max={10000} step={10} />
        </Field>
      </div>
    </ActionForm>
  );
}
