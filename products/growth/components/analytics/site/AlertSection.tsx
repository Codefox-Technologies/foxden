"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { NumberInput } from "@/packages/brand/react/inputs";
import { SettingsSection } from "@/components/settings/Section";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";

/** A manager's; never held. A site that counts views only keeps no visit rows, so it is never alerted. */
export function AlertSection({
  alert,
  save,
  channels,
  manager,
  viewsOnly,
}: {
  alert: { on: boolean; times: number; atLeast: number; destinationId: string | null };
  save: (prev: ActionState, form: FormData) => Promise<ActionState>;
  channels: ReadonlyArray<{ value: string; label: string }>;
  manager: boolean;
  viewsOnly: boolean;
}) {
  return (
    <SettingsSection id="traffic-alert" title="Tell us when visits jump" description="When the last hour's page views are several times the usual for that hour over the last four weeks, the managers are told, twice a day at most.">
      <ActionForm action={save} className="growth-stack">
        {!manager ? <ReadOnlyNote>A person who can manage this site sets its alert.</ReadOnlyNote> : null}
        {viewsOnly ? <ReadOnlyNote>This site counts page views only, so it keeps no visits to compare: it is never alerted.</ReadOnlyNote> : null}
        <Switch name="on" value="on" defaultChecked={alert.on} label="Tell the managers" disabled={!manager} />
        <span className="growth-actions">
          <Field label="Times the usual">
            <NumberInput name="times" defaultValue={String(alert.times)} min={2} max={10} step={1} disabled={!manager} />
          </Field>
          <Field label="At least, views in the hour">
            <NumberInput name="at_least" defaultValue={String(alert.atLeast)} min={20} max={10000} step={10} disabled={!manager} />
          </Field>
        </span>
        {channels.length ? (
          <Field label="Also post to">
            <Select name="destination" defaultValue={alert.destinationId ?? ""} disabled={!manager}>
              <option value="">No channel</option>
              {channels.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {manager ? (
          <FormActions>
            <Button type="submit" variant="secondary">
              Save the alert
            </Button>
          </FormActions>
        ) : null}
      </ActionForm>
    </SettingsSection>
  );
}
