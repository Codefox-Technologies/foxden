"use client";

import { useEffect, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Checkbox } from "@/packages/brand/react/Choice";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { Button, Field, Input, Select } from "@/packages/brand/react/controls";
import { FormSection } from "@/packages/brand/react/FormLayout";
import { refusalOnly, SaveBar, useUnsaved } from "./SaveBar";
import { Alert } from "@/packages/brand/react/Notice";
import { saveNoticeDefaultsAction, saveNotificationsAction } from "@/app/(app)/settings/notification-actions";
import type { NoticeSettings, ResolvedChoice } from "@/lib/notifications/choices";
import type { OrganisationDefaults } from "@/lib/notifications/defaults";
import { TOPICS, type Topic, type TopicChoices } from "@/lib/notifications/topics";
import { DIGEST_WORDS, EMAIL_WORDS, hourWords, MAX_OVERDUE_DAYS, TOPIC_WORDS, WAITING_EVERY_WORDS } from "@/lib/notifications/words";
import styles from "./NotificationChoices.module.css";

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/**
 * Each topic as a row of one table: what it is, whether it reaches the inbox, and when it is mailed. The two columns
 * are headed once, so a row is its sentence and two controls. Shared by a person's form and a manager's.
 */
function TopicRows({ choices, scope }: { choices: Record<Topic, TopicChoices & { own?: boolean }>; scope: string }) {
  return (
    <div className={`lib-card-list ${styles.topics}`} role="group" aria-label="By topic">
      <div className={styles.topicHead} aria-hidden="true">
        <span>Topic</span>
        <span>Inbox</span>
        <span>Email</span>
      </div>
      <ul className={styles.topicRows}>
        {TOPICS.map((topic) => {
          const words = TOPIC_WORDS[topic];
          const id = `${scope}-${topic}`;
          return (
            <li key={topic} className={styles.topic}>
              <span className={styles.topicWhat}>
                <span className={styles.topicLabel} id={id}>{words.label}</span>
                <span className="fx-hint">{words.hint}</span>
              </span>
              <label className={styles.choice}>
                <input type="checkbox" name={`inbox.${topic}`} defaultChecked={choices[topic].inbox} aria-label={`Inbox: ${words.label}`} />
                <span className={styles.phoneOnly} aria-hidden="true">Inbox</span>
              </label>
              <span className={styles.email}>
                <span className={`fx-label ${styles.phoneOnly}`} aria-hidden="true">Email</span>
                <Select name={`email.${topic}`} defaultValue={choices[topic].email} aria-label={`Email: ${words.label}`} search={false}>
                  {(["now", "digest", "off"] as const).map((w) => <option key={w} value={w}>{EMAIL_WORDS[w]}</option>)}
                </Select>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The time zone this browser is in, once it has drawn: offered, never saved until the person saves. */
function useBrowserZone(): string | null {
  const [zone, setZone] = useState<string | null>(null);
  useEffect(() => setZone(Intl.DateTimeFormat().resolvedOptions().timeZone ?? null), []);
  return zone;
}

/**
 * Settings, Notifications (design §9): what reaches this person, by topic; their
 * digest, its hour and time zone (the organisation's until they choose; this browser's zone offered); watching
 * what they write; and mentions made by an AI.
 */
export function NotificationChoices({
  choices,
  settings,
  mail,
  zones,
  organisation,
}: {
  choices: Record<Topic, ResolvedChoice>;
  settings: NoticeSettings;
  mail: boolean;
  zones: string[];
  organisation: { digestHour: number; timeZone: string; waitingEvery: keyof typeof WAITING_EVERY_WORDS };
}) {
  const browser = useBrowserZone();
  const [zone, setZone] = useState(settings.ownZone ? settings.timeZone : "");
  const unsaved = useUnsaved(zone);
  const offer = browser && browser !== (zone || organisation.timeZone) && zones.includes(browser) ? browser : null;
  return (
    // A long form: Save appears when something changed and stays in reach (SaveBar); a toast says it is saved.
    <ActionForm<ActionState> action={saveNotificationsAction} onError={toastRefusal("Could not save your notifications.")} className={styles.form} messageAt="end" renderMessage={refusalOnly} onSuccess={(state) => (toastNotice(state), unsaved.saved())}>
      {!mail && (
        <Alert tone="info" size="sm" title="Email is not set up yet">
          Nothing is mailed until it is. Your email choices are kept for then, and your inbox works now.
        </Alert>
      )}
      <FormSection className={styles.wide} title="By topic" description="Where each kind of news goes: your inbox here, and email at once, in your digest, or not at all.">
        <TopicRows choices={choices} scope="mine" />
      </FormSection>

      <FormSection title="Your digest" description="One email with everything you chose to get in the digest.">
        <div className={styles.fields}>
          <Field label="How often">
            <Select name="digest" defaultValue={settings.digest} search={false}>
              {(["daily", "weekdays", "off"] as const).map((d) => <option key={d} value={d}>{DIGEST_WORDS[d]}</option>)}
            </Select>
          </Field>
          <Field label="At">
            <Select name="digestHour" defaultValue={settings.ownHour ? String(settings.digestHour) : ""} search={false}>
              <option value="">{`${hourWords(organisation.digestHour)}, as everyone`}</option>
              {HOURS.map((h) => <option key={h} value={h}>{hourWords(h)}</option>)}
            </Select>
          </Field>
          <Field label="Time zone">
            <Select name="timeZone" value={zone} onChange={(e) => setZone(e.target.value)}>
              <option value="">{`${organisation.timeZone}, as everyone`}</option>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </Select>
          </Field>
        </div>
        {offer && (
          <p className={styles.offer}>
            <span className="fx-hint">This browser is on {offer}.</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => setZone(offer)}>Use {offer}</Button>
          </p>
        )}
      </FormSection>

      <FormSection title="Waiting for your review" description="A summary of the suggestions and suggested pages waiting for you, sent at your digest's hour, and only when something waits.">
        <div className={styles.fields}>
          <Field label="Summarise it">
            <Select name="waitingEvery" defaultValue={settings.ownWaiting ? settings.waitingEvery : ""} search={false}>
              <option value="">{`${WAITING_EVERY_WORDS[organisation.waitingEvery]}, as everyone`}</option>
              {(["daily", "weekly", "off"] as const).map((w) => <option key={w} value={w}>{WAITING_EVERY_WORDS[w]}</option>)}
            </Select>
          </Field>
        </div>
      </FormSection>

      <FormSection title="Pages and AI">
        <Checkbox name="watchOwn" defaultChecked={settings.watchOwn} label="Watch the pages I create or edit" description="You are told when someone else changes them." />
        <div className={styles.fields}>
          <Field label="When an AI mentions you">
            <Select name="aiMentions" defaultValue={settings.aiMentions} search={false}>
              <option value="mention">Tell me like any mention</option>
              <option value="digest">Keep it for the digest</option>
            </Select>
          </Field>
        </div>
      </FormSection>
      <SaveBar unsaved={unsaved} onDiscard={() => setZone(settings.ownZone ? settings.timeZone : "")} />
    </ActionForm>
  );
}

/** Settings, Company, a manager's: what everyone gets until they choose for themselves. */
export function NotificationDefaults({ defaults, zones }: { defaults: OrganisationDefaults; zones: string[] }) {
  const unsaved = useUnsaved();
  return (
    <ActionForm<ActionState> action={saveNoticeDefaultsAction} onError={toastRefusal("Could not save everyone's defaults.")} className={styles.form} messageAt="end" renderMessage={refusalOnly} onSuccess={(state) => (toastNotice(state), unsaved.saved())}>
      <FormSection className={styles.wide} title="By topic" description="Where each kind of news goes for someone who has not chosen yet.">
        <TopicRows choices={defaults.choices} scope="everyone" />
      </FormSection>
      <FormSection title="The digest, and what waits for review" description="Each person can choose their own hour and time zone; these are for everyone else.">
        <div className={styles.fields}>
          <Field label="The digest goes at">
            <Select name="digestHour" defaultValue={String(defaults.digestHour)} search={false}>
              {HOURS.map((h) => <option key={h} value={h}>{hourWords(h)}</option>)}
            </Select>
          </Field>
          <Field label="Company time zone">
            <Select name="timeZone" defaultValue={defaults.timeZone}>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </Select>
          </Field>
          <Field label="Summarise what waits for review">
            <Select name="waitingEvery" defaultValue={defaults.waitingEvery} search={false}>
              {(["daily", "weekly", "off"] as const).map((w) => <option key={w} value={w}>{WAITING_EVERY_WORDS[w]}</option>)}
            </Select>
          </Field>
          <Field label="A wait is long after" hint="Days. A long wait is marked for whoever it waits on.">
            <Input name="waitingOverdueDays" type="number" min={1} max={MAX_OVERDUE_DAYS} step={1} defaultValue={defaults.waitingOverdueDays} required />
          </Field>
        </div>
      </FormSection>
      <SaveBar unsaved={unsaved} label="Save everyone's defaults" />
    </ActionForm>
  );
}
