"use client";

import { guard } from "@/lib/attempt";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Field, Fieldset, FormActions } from "@/packages/brand/react/Form";
import { NumberInput, Textarea } from "@/packages/brand/react/inputs";
import {
  LIBRARY_FILING_CHOICES,
  LIBRARY_FILING_COPY,
  LIBRARY_FILING_LABEL,
  LIBRARY_FILING_READERS,
  type LibraryFilingChoice,
} from "@/lib/library/filing-from";
import {
  LIBRARY_ROOM_DELIVERY,
  LIBRARY_ROOM_DELIVERY_COPY,
  LIBRARY_ROOM_DELIVERY_LABEL,
  type LibraryRoomDelivery,
} from "@/lib/library/room-delivery";
import { updateInstanceSettingsAction } from "./actions";
import { formMessage } from "./form-message";
import s from "./settings.module.css";

export interface InstanceSettingsValues {
  tsaUrls: string[];
  reminderCadenceDays: number;
  reminderCap: number;
  retentionYears: number;
  libraryRoomDelivery: LibraryRoomDelivery;
  /** Which signed documents are filed in Library (0035, 0043), and whether Library is paired at all. */
  libraryFiling: LibraryFilingChoice;
  libraryPaired: boolean;
}

/** Instance-wide policy, saved together. A refusal is said above Save and changes nothing. */
export default function InstanceSettingsForm({ values }: { values: InstanceSettingsValues }) {
  return (
    <ActionForm
      action={guard("Could not save the settings", updateInstanceSettingsAction)}
      className={s.fields}
      messageAt="end"
      renderMessage={formMessage}
      footer={
        <FormActions className={s.actions}>
          <SubmitButton className="fx-btn fx-btn-primary" pendingLabel="Saving…">
            Save settings
          </SubmitButton>
        </FormActions>
      }
    >
      <Field className={s.field} label="Timestamp authorities" hint="One https URL per line, tried in order.">
        <Textarea name="tsaUrls" rows={3} spellCheck={false} defaultValue={values.tsaUrls.join("\n")} />
      </Field>

      <Fieldset legend="Reminders and retention">
        <div className={s.pair}>
          <Field label="Days between reminders" hint="0 turns reminders off.">
            <NumberInput name="reminderCadenceDays" min={0} step={1} defaultValue={String(values.reminderCadenceDays)} />
          </Field>
          <Field label="Reminders per signer" hint="The most any one signer is sent.">
            <NumberInput name="reminderCap" min={1} step={1} defaultValue={String(values.reminderCap)} />
          </Field>
        </div>
        <Field
          className={s.field}
          label="Retention (years)"
          hint="From 1 to 30. This is the period you declare in your policy; Corsac does not delete documents by itself."
        >
          <NumberInput className={s.short} name="retentionYears" min={1} max={30} step={1} defaultValue={String(values.retentionYears)} />
        </Field>
      </Fieldset>

      <Fieldset legend="Library">
        <RadioGroup
          label={LIBRARY_ROOM_DELIVERY_LABEL}
          hint="Corsac decides again at every view. A document that is private, or not completed, is never shown."
          name="libraryRoomDelivery"
          defaultValue={values.libraryRoomDelivery}
          options={LIBRARY_ROOM_DELIVERY.map((choice) => ({
            value: choice,
            label: LIBRARY_ROOM_DELIVERY_COPY[choice].label,
            description: LIBRARY_ROOM_DELIVERY_COPY[choice].hint,
          }))}
        />
        <input type="hidden" name="libraryFilingShown" value="1" />
        <RadioGroup
          label={LIBRARY_FILING_LABEL}
          hint={
            values.libraryPaired ? (
              LIBRARY_FILING_READERS
            ) : (
              <>
                {LIBRARY_FILING_READERS} Library is not paired with this server yet, so nothing is filed until it is.
                Whoever runs the server can pair it.
              </>
            )
          }
          name="libraryFiling"
          defaultValue={values.libraryFiling}
          options={LIBRARY_FILING_CHOICES.map((choice) => ({
            value: choice,
            label: LIBRARY_FILING_COPY[choice].label,
            description: LIBRARY_FILING_COPY[choice].hint,
          }))}
        />
      </Fieldset>
    </ActionForm>
  );
}
