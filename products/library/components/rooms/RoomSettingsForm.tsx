"use client";

import { useRef } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { formatDate } from "@codefox/shared/format";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "./failed";
import { Checkbox } from "@/packages/brand/react/Choice";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Field, Input, Textarea } from "@/packages/brand/react/controls";
import { updateRoomSettingsAction } from "@/app/(app)/rooms/actions";
import { SETTINGS_TEXT_FIELDS } from "@/lib/rooms/settings-form";
import styles from "./rooms.module.css";

export interface RoomSettingsValues {
  name: string;
  preparedFor: string;
  contactEmail: string;
  expiresOn: string;
  verifyEveryVisit: boolean;
  allowedDomains: string;
  blockedDomains: string;
  retentionDays: string;
}

/**
 * The room's settings that are not its content (the side panel's Settings): when it closes, whom it greets, whom
 * people write to, and under More what is rarely touched. Its name is changed on the room itself, and who can open
 * it in Share, so neither is sent from here; of the rest only what the person changed is.
 */
/** Today in the browser's own calendar, as a date field writes it. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function RoomSettingsForm({ roomId, manage, mail, values, closed = false }: { roomId: string; manage: boolean; mail: boolean; values: RoomSettingsValues; /** Past its closing day: the day is not changed here (publishing again opens it). */ closed?: boolean }) {
  const confirm = useConfirm();
  const agreed = useRef(false);
  return (
    <ActionForm<ActionState>
      action={updateRoomSettingsAction.bind(null, roomId)}
      className={styles.form}
      onError={toastRefusal("The settings were not saved")}
      onSubmit={(event) => {
        if (agreed.current) return void (agreed.current = false);
        const form = event.currentTarget;
        const day = String(new FormData(form).get("expiresOn") ?? "");
        // A day already past closes the room the moment it is saved: asked first, never silently (readiness L31).
        if (!day || day === values.expiresOn || day >= today()) return;
        event.preventDefault();
        void confirm({
          title: "Close the room now?",
          message: `${formatDate(new Date(`${day}T12:00:00`))} has passed, so saving it closes the room at once: every link says it has closed. Publishing it again opens it.`,
          confirmLabel: "Save and close it",
          tone: "danger",
        }).then((yes) => {
          if (!yes) return;
          agreed.current = true;
          form.requestSubmit();
        });
      }}
    >
      <fieldset disabled={!manage} className={`${styles.stack} ${styles.fieldset}`}>
        {/* What the form showed, beside what is saved: only a field the person changed is written (updateRoomSettingsAction). */}
        {SETTINGS_TEXT_FIELDS.map((f) => (
          <input key={f} type="hidden" name={`was_${f}`} value={values[f]} />
        ))}
        <input type="hidden" name="was_verifyEveryVisit" value={values.verifyEveryVisit ? "on" : ""} />
        <Field label="Closes on" hint={closed ? "It has closed. Publish it again to open it, then set the day it closes." : "After this day every link says the room has closed. Blank keeps it open."}>
          {/* Read only on a closed room, so a save of the rest is not refused over it (readiness L31). */}
          <Input name="expiresOn" type="date" defaultValue={values.expiresOn} readOnly={closed} />
        </Field>
        <Field label="Prepared for" hint="The company or people it greets at the top. Blank greets nobody.">
          <Input name="preparedFor" maxLength={120} defaultValue={values.preparedFor} />
        </Field>
        <Field label="Contact address" hint="Whom people write to. Yours when blank.">
          <Input name="contactEmail" type="email" defaultValue={values.contactEmail} />
        </Field>
        <Accordion
          items={[
            {
              value: "more",
              title: "More",
              content: (
                <div className={styles.stack}>
                  <Checkbox
                    name="verifyEveryVisit"
                    defaultChecked={values.verifyEveryVisit}
                    disabled={!mail && !values.verifyEveryVisit}
                    label="Check their address on every visit"
                    description={mail ? "A code to their own address each visit, so a forwarded link does not open." : "Needs email, which is not set up here."}
                  />
                  <Field label="Company domains" hint="One per line, such as apex.co.za. Who can open the room is chosen in Share; these are the companies its link is for when it is for one company.">
                    <Textarea name="allowedDomains" rows={2} defaultValue={values.allowedDomains} />
                  </Field>
                  <Field label="Blocked domains" hint="No one at these is added or let in.">
                    <Textarea name="blockedDomains" rows={2} defaultValue={values.blockedDomains} />
                  </Field>
                  <Field label="Keep visit records for (days)" hint="Blank keeps them for the life of the room.">
                    <Input name="retentionDays" type="number" inputMode="numeric" min={1} max={3650} defaultValue={values.retentionDays} />
                  </Field>
                </div>
              ),
            },
          ]}
        />
        {manage && (
          <div>
            <button type="submit" className="fx-btn fx-btn-primary">Save</button>
          </div>
        )}
      </fieldset>
    </ActionForm>
  );
}
