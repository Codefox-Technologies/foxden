"use client";

import { ORGANIZATION_COPY, VISIBILITY_COPY, VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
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

interface InstanceSettingsValues {
  /** Where a new document starts on the sharing ladder; null where every document is private (the playground). */
  defaultSharing: Visibility | null;
  tsaUrls: string[];
  reminderCadenceDays: number;
  reminderCap: number;
  libraryRoomDelivery: LibraryRoomDelivery;
  libraryFiling: LibraryFilingChoice;
  libraryRooms: boolean;
  libraryPaired: boolean;
}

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
      {values.defaultSharing && (
        <RadioGroup
          label={ORGANIZATION_COPY.defaultSharingLabel}
          hint="Its owner can change the level of each document afterwards."
          name="defaultSharing"
          defaultValue={values.defaultSharing}
          options={VISIBILITY_ORDER.map((v) => ({
            value: v,
            label: VISIBILITY_COPY[v].label,
            description: VISIBILITY_COPY[v].audience,
          }))}
        />
      )}

      <Fieldset legend="Reminders">
        <div className={s.pair}>
          <Field label="Days between reminders" hint="0 turns reminders off.">
            <NumberInput name="reminderCadenceDays" min={0} step={1} defaultValue={String(values.reminderCadenceDays)} />
          </Field>
          <Field label="Reminders per signer" hint="The most any one signer is sent.">
            <NumberInput name="reminderCap" min={1} step={1} defaultValue={String(values.reminderCap)} />
          </Field>
        </div>
      </Fieldset>

      {values.libraryRooms && (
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
      )}
      {values.libraryPaired && (
        <>
          <input type="hidden" name="libraryFilingShown" value="1" />
          <RadioGroup
            label={LIBRARY_FILING_LABEL}
            hint={LIBRARY_FILING_READERS}
            name="libraryFiling"
            defaultValue={values.libraryFiling}
            options={LIBRARY_FILING_CHOICES.map((choice) => ({
              value: choice,
              label: LIBRARY_FILING_COPY[choice].label,
              description: LIBRARY_FILING_COPY[choice].hint,
            }))}
          />
        </>
      )}

      <Field className={s.field} label="Timestamp authorities" hint="Who vouches for when a document was sealed. One https URL per line, tried in order.">
        <Textarea name="tsaUrls" rows={3} spellCheck={false} defaultValue={values.tsaUrls.join("\n")} />
      </Field>
    </ActionForm>
  );
}
