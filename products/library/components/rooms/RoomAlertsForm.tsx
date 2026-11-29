"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import type { AlertKind } from "@/lib/db/schema/rooms";
import { ALERT_KINDS, ALERT_WORDS } from "@/lib/rooms/visits/alert-words";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "./failed";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Field, Input } from "@/packages/brand/react/controls";
import { setRoomAlertsAction } from "@/app/(app)/rooms/[id]/settings/alerts-actions";
import styles from "./rooms.module.css";
import visits from "./visits.module.css";

/**
 * A room's alerts: what it tells its owner, in the inbox and by email while email is set up (each
 * person chooses which in Settings), and a Slack channel, offered only while the operator has set a bot token.
 */
export function RoomAlertsForm({ roomId, manage, slack, mail, values }: { roomId: string; manage: boolean; slack: boolean; mail: boolean; values: { kinds: AlertKind[]; slackChannel: string } }) {
  return (
    <ActionForm<ActionState> action={setRoomAlertsAction.bind(null, roomId)} className={`${styles.form} ${visits.alertsBlock}`} onError={toastRefusal("The alerts were not saved")}>
      <fieldset disabled={!manage} className={`${styles.stack} ${styles.fieldset}`}>
        <legend className="fx-sr-only">Alerts to the room&apos;s owner</legend>
        {ALERT_KINDS.map((k) => (
          <Checkbox key={k} name={`alert-${k}`} defaultChecked={values.kinds.includes(k)} label={ALERT_WORDS[k].label} description={ALERT_WORDS[k].hint} />
        ))}
        {slack ? (
          <Field label="Slack channel" hint="These alerts also go to this channel (its name or id). Invite the Vulpes bot to it first. Blank: Slack is not told.">
            <Input name="slackChannel" maxLength={81} defaultValue={values.slackChannel} placeholder="#room-alerts" />
          </Field>
        ) : (
          <p className="fx-hint">Slack is not connected here yet. Until then these alerts go to your inbox{mail ? ", and by email if you choose that in your notifications" : ""}.</p>
        )}
        {manage && (
          <div>
            <button type="submit" className="fx-btn fx-btn-primary">Save the alerts</button>
          </div>
        )}
      </fieldset>
    </ActionForm>
  );
}
