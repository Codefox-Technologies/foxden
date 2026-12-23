"use client";

import { CheckboxGroup, Switch } from "@/packages/brand/react/Choice";
import { TimeInput } from "@/packages/brand/react/DateField";
import { Field } from "@/packages/brand/react/Form";
import { Input, NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { SEQUENCE_LIMITS, type SequenceDefinition, type Weekday } from "@/lib/outbound/definition";
import { SEQUENCE_COPY } from "@/lib/outbound/words";

const DAYS: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY_WORDS: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export interface SequenceSettingsValue {
  name: string;
  description: string;
  dailyNew: number;
  ruleEntries: boolean;
  timeZone: string;
}

/** Tracking is off by default, for deliverability. */
export function SequenceSettings({
  def,
  setDef,
  value,
  set,
  mailboxes,
}: {
  def: SequenceDefinition;
  setDef: (next: SequenceDefinition) => void;
  value: SequenceSettingsValue;
  set: (next: SequenceSettingsValue) => void;
  mailboxes: Array<{ id: string; address: string; owner: string; sending: boolean }>;
}) {
  const own = def.window;
  return (
    <div className="growth-stack">
      <Field label="Name">
        <Input value={value.name} maxLength={SEQUENCE_LIMITS.name} onValueChange={(name) => set({ ...value, name })} />
      </Field>
      <Field label="What it is for" hint="Only your team sees it.">
        <Textarea value={value.description} rows={2} autoGrow maxLength={SEQUENCE_LIMITS.description} onValueChange={(description) => set({ ...value, description })} />
      </Field>
      <CheckboxGroup
        legend="Sends from"
        hint={mailboxes.length ? "Each person gets one mailbox, their owner's in Customers where it is one of these, and keeps it." : "No outreach mailbox yet: connect one on Settings, Outreach."}
        value={def.mailbox_ids}
        onValueChange={(ids: string[]) => setDef({ ...def, mailbox_ids: mailboxes.filter((m) => ids.includes(m.id)).map((m) => m.id) })}
        options={mailboxes.map((m) => ({ value: m.id, label: m.address, description: `${m.owner}${m.sending ? "" : ", not sending now"}` }))}
      />
      <Switch
        label="Its own sending hours"
        description={own ? "Read in each person's zone." : "The workspace's hours (Settings, Outreach), read in each person's zone."}
        checked={own !== null}
        onCheckedChange={(on) => setDef({ ...def, window: on ? { days: ["mon", "tue", "wed", "thu", "fri"], from: "08:00", to: "17:30" } : null })}
      />
      {own ? (
        <div className="growth-stack">
          <Field label="Days">
            <ToggleGroup type="multiple" label="Days" value={own.days} onValueChange={(v: string[]) => setDef({ ...def, window: { ...own, days: DAYS.filter((d) => v.includes(d)) } })} items={DAYS.map((d) => ({ value: d, label: DAY_WORDS[d] }))} />
          </Field>
          <div className="growth-inline">
            <Field label="From">
              <TimeInput value={own.from} onValueChange={(v) => v && setDef({ ...def, window: { ...own, from: v } })} />
            </Field>
            <Field label="To">
              <TimeInput value={own.to} onValueChange={(v) => v && setDef({ ...def, window: { ...own, to: v } })} />
            </Field>
          </div>
        </div>
      ) : null}
      <Field label="Time zone" hint="For people in a country with several zones, and people whose country is not known.">
        <Input value={value.timeZone} onValueChange={(timeZone) => set({ ...value, timeZone })} />
      </Field>
      <Field label="People who start a day" hint={`1 to ${SEQUENCE_LIMITS.dailyNew.max}, from every door; the rest start on the days after, in order.`}>
        <NumberInput
          value={String(value.dailyNew)}
          min={SEQUENCE_LIMITS.dailyNew.min}
          max={SEQUENCE_LIMITS.dailyNew.max}
          onValueChange={(v) => set({ ...value, dailyNew: Math.max(SEQUENCE_LIMITS.dailyNew.min, Math.min(SEQUENCE_LIMITS.dailyNew.max, Math.round(Number(v)) || value.dailyNew)) })}
        />
      </Field>
      <Switch label="Let a rule in Customers or a journey add people" description="Within the daily limit; past it they wait for the next day with room." checked={value.ruleEntries} onCheckedChange={(ruleEntries) => set({ ...value, ruleEntries })} />
      <fieldset className="growth-stack-tight">
        <legend className="growth-ins-label">Tracking</legend>
        <Switch label="Count opens" checked={def.tracking.opens} onCheckedChange={(opens) => setDef({ ...def, tracking: { ...def.tracking, opens } })} />
        <Switch label="Count clicks" checked={def.tracking.clicks} onCheckedChange={(clicks) => setDef({ ...def, tracking: { ...def.tracking, clicks } })} />
        <p className="growth-muted">{SEQUENCE_COPY.trackingOff}</p>
      </fieldset>
    </div>
  );
}
