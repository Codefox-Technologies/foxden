"use client";

import { useMemo } from "react";
import { RadioCards, Switch } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { TimeInput } from "@/packages/brand/react/DateField";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Field } from "@/packages/brand/react/Form";
import { Input, NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { MultiSelect } from "@/packages/brand/react/TagInput";
import { JOURNEY_LIMITS, type Condition, type JourneyDefinition, type Trigger, type TriggerKind } from "@/lib/journeys/definition";
import { TRIGGER_KINDS } from "@/lib/journeys/kinds";
import { suiteTriggerOffered, type SuiteTriggerLinks } from "@/lib/journeys/kinds/suite";
import { DEALS_KEPT_JOURNEY, KIND_LABELS, triggerWords, type Names } from "@/lib/journeys/words";
import { callOutcomeWords } from "@/lib/outbound/words";
import { ConditionPicker, type PickerLists } from "./ConditionPicker";
import { ActivityBuilder, freshMatch } from "@/components/scoring/ActivityBuilder";
import type { ActivityLists } from "@/lib/scoring/activity/kinds";

const NO_ACTIVITY_LISTS: ActivityLists = { campaigns: [], forms: [], guides: [], surveys: [], topics: [], sites: [], sequences: [], unavailable: {} };

export interface EditorLists extends PickerLists {
  forms: ReadonlyArray<{ id: string; name: string }>;
  senders: ReadonlyArray<{ id: string; label: string }>;
  members: ReadonlyArray<{ id: string; name: string; email: string; agent: boolean }>;
  attributeKeys: readonly string[];
  /** Those a manager added, on or not. */
  destinations: ReadonlyArray<{ id: string; name: string; host: string; on: boolean }>;
  /** In words ("3 emails in 7 days") while it is on, else null: an email step may go past it. */
  frequencyCap: string | null;
  /** Journeys may only take people off topics (a workspace setting). */
  topicsOffOnly: boolean;
  /** The topics a Put on a topic step may name: those whose rule mails existing customers. */
  customerTopicIds: readonly string[];
  scoring?: { lists: ActivityLists; thresholds: ReadonlyArray<{ id: string; name: string }>; groups: ReadonlyArray<{ id: string; name: string }> } | null;
  /**
   * Each product's triggers are offered only while it is linked; the call outcomes are those Cape has told
   * so far.
   */
  suite?: { links: SuiteTriggerLinks; callOutcomes: readonly string[] } | null;
}

interface Part {
  def: JourneyDefinition;
  setDef: (next: JourneyDefinition) => void;
  names: Names;
  lists: EditorLists;
  started: boolean;
}

const TRIGGERS: TriggerKind[] = ["topic_joined", "form_signup", "matches", "quiet", "date", "deal_stage", "activity", "score", "meeting_booked", "call_wrapped", "release_signed"];
const anyClick: Condition = { kind: "email", step_id: null, did: "clicked", link_position: null };

function freshTrigger(kind: TriggerKind, def: JourneyDefinition, lists: EditorLists): Trigger {
  switch (kind) {
    case "topic_joined":
      return { kind, topic_id: def.topic_id, include_imports: false };
    case "form_signup":
      return { kind, form_id: lists.forms[0]?.id ?? null };
    case "matches":
      return { kind, condition: { kind: "rules", rules: { match: "all", rules: [{ field: "tag", op: "has", value: lists.tags[0] ?? "" }] } }, at_start: "skip" };
    case "quiet":
      return { kind, days: JOURNEY_LIMITS.quietDays.default, min_sent: JOURNEY_LIMITS.minSent.default, time: "09:00", at_start: "skip" };
    case "date":
      return { kind, date: "added", attribute_key: null, time: "09:00" };
    case "deal_stage":
      return { kind, stage_ids: lists.fennec?.stages[0] ? [lists.fennec.stages[0].id] : [], who: "main" };
    case "activity":
      return { kind, match: freshMatch("page_view") };
    case "score":
      return { kind, score_key: "main", threshold_id: lists.scoring?.thresholds.at(-1)?.id ?? "", direction: "up" };
    case "meeting_booked":
    case "release_signed":
      return { kind };
    case "call_wrapped":
      return { kind, outcomes: [] };
  }
}

const num = (v: string, lo: number, hi: number, fallback: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && v !== "" ? Math.min(hi, Math.max(lo, n)) : fallback;
};

const AT_START = [
  { value: "enter", label: "Enter now", description: "Everyone who matches when it starts enters at once, then more as they come to match." },
  { value: "skip", label: "Only people who come to match later", description: "Who matches when it starts is left out; it waits for the next ones." },
];

export function TriggerInspector({ def, setDef, names, lists, started }: Part) {
  const t = def.trigger;
  const set = (trigger: Trigger) => setDef({ ...def, trigger });
  // For a person who may not see revenue: kept exactly as set, its stages and who enters.
  if (t.kind === "deal_stage" && !lists.fennec?.deals) {
    return (
      <div className="growth-stack-tight">
        <p>{triggerWords(t, names)}.</p>
        <p className="growth-muted">{DEALS_KEPT_JOURNEY}</p>
      </div>
    );
  }
  return (
    <div className="growth-stack">
      <Field label="Starts when someone" hint={started ? "A started journey keeps what starts it: duplicate it to start another way." : undefined}>
        <Select value={t.kind} disabled={started} onChange={(e) => set(freshTrigger(e.currentTarget.value as TriggerKind, def, lists))}>
          {TRIGGERS.filter((k) => t.kind === k || ((k !== "deal_stage" || lists.fennec?.deals) && suiteTriggerOffered(k, lists.suite?.links))).map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </Select>
      </Field>
      {t.kind === "topic_joined" ? (
        <>
          <Field label="Topic">
            <Select value={t.topic_id ?? ""} onChange={(e) => set({ ...t, topic_id: e.currentTarget.value || null })}>
              {lists.topics.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          <Switch label="Count imported contacts" description="Off, only people who subscribe themselves (a form, a confirmation, a person adding them one at a time) enter." checked={t.include_imports} onCheckedChange={(on) => set({ ...t, include_imports: on })} />
        </>
      ) : null}
      {t.kind === "form_signup" ? (
        <Field label="Form" hint={lists.forms.length ? "Each confirmed sign-up through it enters." : "There is no form yet: make one on Forms."}>
          <Select value={t.form_id ?? ""} disabled={!lists.forms.length} onChange={(e) => set({ ...t, form_id: e.currentTarget.value || null })}>
            {lists.forms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {t.kind === "deal_stage" ? (
        <>
          <Field label="Stages" hint={lists.fennec?.stages.length ? "Several, so a deal that skips one is still caught. The deals in Customers are read every ten minutes." : "No stages have been read from Customers yet."}>
            <MultiSelect
              value={t.stage_ids}
              onValueChange={(ids) => set({ ...t, stage_ids: ids })}
              options={(lists.fennec?.stages ?? []).map((s) => ({ value: s.id, label: `${s.label} (${s.pipeline})` }))}
              placeholder="Choose stages"
            />
          </Field>
          <RadioCards
            legend="Who enters"
            value={t.who}
            onValueChange={(v) => set({ ...t, who: v === "everyone" ? "everyone" : "main" })}
            options={[
              { value: "main", label: "Its main contact", description: "The person the deal is with in Customers." },
              { value: "everyone", label: "Everyone on the deal", description: "Each person on it in Customers, once each." },
            ]}
          />
        </>
      ) : null}
      {t.kind === "meeting_booked" ? <p className="growth-muted">{TRIGGER_KINDS.meeting_booked.about}</p> : null}
      {t.kind === "release_signed" ? <p className="growth-muted">{TRIGGER_KINDS.release_signed.about}</p> : null}
      {t.kind === "call_wrapped" ? (
        <Field label="What came of the call" hint="Leave it empty for any outcome. The outcomes are the ones calls from outreach have had so far.">
          <MultiSelect
            value={t.outcomes}
            onValueChange={(outcomes) => set({ ...t, outcomes })}
            options={[...new Set([...(lists.suite?.callOutcomes ?? []), ...t.outcomes])].map((key) => ({ value: key, label: callOutcomeWords(key) }))}
            placeholder="Any outcome"
          />
        </Field>
      ) : null}
      {t.kind === "matches" ? (
        <>
          <ConditionPicker label="Comes to match" value={t.condition} onChange={(c) => set({ ...t, condition: c as typeof t.condition })} emails={false} lists={lists} names={names} />
          <RadioCards legend="People who match when it starts" value={t.at_start} onValueChange={(v) => set({ ...t, at_start: v === "enter" ? "enter" : "skip" })} options={AT_START} />
        </>
      ) : null}
      {t.kind === "quiet" ? (
        <>
          <div className="growth-inline">
            <Field label="No open or click for" hint="Days, 30 to 730.">
              <NumberInput value={String(t.days)} min={JOURNEY_LIMITS.quietDays.min} max={JOURNEY_LIMITS.quietDays.max} onValueChange={(v) => set({ ...t, days: num(v, JOURNEY_LIMITS.quietDays.min, JOURNEY_LIMITS.quietDays.max, t.days) })} />
            </Field>
            <Field label="Sent at least" hint="Emails in those days.">
              <NumberInput value={String(t.min_sent)} min={JOURNEY_LIMITS.minSent.min} max={JOURNEY_LIMITS.minSent.max} onValueChange={(v) => set({ ...t, min_sent: num(v, JOURNEY_LIMITS.minSent.min, JOURNEY_LIMITS.minSent.max, t.min_sent) })} />
            </Field>
            <Field label="Looked for daily at" hint={`In ${def.time_zone}.`}>
              <TimeInput value={t.time} onValueChange={(v) => v && set({ ...t, time: v })} />
            </Field>
          </div>
          <RadioCards legend="People who are quiet when it starts" value={t.at_start} onValueChange={(v) => set({ ...t, at_start: v === "enter" ? "enter" : "skip" })} options={AT_START} />
        </>
      ) : null}
      {t.kind === "activity" ? (
        <Field label="What they do" hint="Only what happens from now on starts it: activity brought in from the past never does. Pages count only from remembered, joined browsers.">
          <ActivityBuilder value={t.match} lists={lists.scoring?.lists ?? NO_ACTIVITY_LISTS} onChange={(match) => set({ ...t, match })} />
        </Field>
      ) : null}
      {t.kind === "score" ? (
        <>
          <Field label="Threshold" hint={lists.scoring?.thresholds.length ? "Of the live score rules. A rescore after the rules change starts nothing." : "No score rules are published yet: publish them on People, Scores."}>
            <Select value={t.threshold_id} onChange={(e) => set({ ...t, threshold_id: e.currentTarget.value })}>
              {lists.scoring?.thresholds.some((x) => x.id === t.threshold_id) ? null : <option value={t.threshold_id}>{t.threshold_id ? names.ref(t.threshold_id) : "Choose a threshold"}</option>}
              {(lists.scoring?.thresholds ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          <RadioCards
            legend="When"
            value={t.direction}
            onValueChange={(v) => set({ ...t, direction: v === "down" ? "down" : "up" })}
            options={[
              { value: "up", label: "Reaches it", description: "Their score rises to it as they act, or a point is added by hand." },
              { value: "down", label: "Falls below it", description: "Their points fade, or they unsubscribe, and they drop under it." },
            ]}
          />
          {lists.scoring?.groups.length ? (
            <Field label="Which score">
              <Select value={t.score_key} onChange={(e) => set({ ...t, score_key: e.currentTarget.value })}>
                <option value="main">The score</option>
                {lists.scoring.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
        </>
      ) : null}
      {t.kind === "date" ? (
        <div className="growth-inline">
          <Field label="Each year on the day">
            <Select value={t.date} onChange={(e) => set({ ...t, date: e.currentTarget.value as typeof t.date, attribute_key: e.currentTarget.value === "attribute" ? (t.attribute_key ?? "") : null })}>
              <option value="added">They were added</option>
              <option value="joined_topic">They joined the journey's topic</option>
              <option value="attribute">An attribute holds</option>
            </Select>
          </Field>
          {t.date === "attribute" ? (
            <Field label="Attribute" hint="A date such as 2024-05-17.">
              <Input value={t.attribute_key ?? ""} maxLength={64} placeholder="birthday" onValueChange={(v) => set({ ...t, attribute_key: v })} />
            </Field>
          ) : null}
          <Field label="At" hint={`In ${def.time_zone}.`}>
            <TimeInput value={t.time} onValueChange={(v) => v && set({ ...t, time: v })} />
          </Field>
        </div>
      ) : null}
    </div>
  );
}

export function LeavesInspector({ def, setDef, names, lists }: Part) {
  const reads = def.trigger.kind === "matches" || def.trigger.kind === "quiet";
  return (
    <div className="growth-stack">
      <SectionHead as="h3" title="When they leave" />
      <p className="growth-muted">Everyone leaves at the end of the path. They also leave when they unsubscribe, are archived or erased, or go on the do-not-mail list.</p>
      <Switch label="They reach the goal" disabled={!def.goal} description={def.goal ? "Once the goal is reached, nothing more goes to them." : "Set a goal below first."} checked={def.exit.on_goal && Boolean(def.goal)} onCheckedChange={(on) => setDef({ ...def, exit: { ...def.exit, on_goal: on } })} />
      {reads ? <Switch label="They no longer match" description="Checked every few minutes, and again before each email." checked={def.exit.on_stop_matching} onCheckedChange={(on) => setDef({ ...def, exit: { ...def.exit, on_stop_matching: on } })} /> : null}
      {def.exit.when ? (
        <div className="growth-stack-tight">
          <ConditionPicker label="Also leave when" value={def.exit.when} onChange={(c) => setDef({ ...def, exit: { ...def.exit, when: c } })} emails lists={lists} names={names} />
          <span>
            <Button size="sm" variant="ghost" onClick={() => setDef({ ...def, exit: { ...def.exit, when: null } })}>
              No other reason to leave
            </Button>
          </span>
        </div>
      ) : (
        <span>
          <Button size="sm" onClick={() => setDef({ ...def, exit: { ...def.exit, when: { kind: "rules", rules: { match: "all", rules: [{ field: "tag", op: "has", value: lists.tags[0] ?? "" }] } } } })}>
            Add another reason to leave
          </Button>
        </span>
      )}
      <SectionHead as="h3" title="The goal" />
      <Switch
        label="It has a goal"
        description="Counted for everyone who entered more than the days below ago. A goal does not end anyone's pass unless you say so above."
        checked={Boolean(def.goal)}
        onCheckedChange={(on) => setDef({ ...def, goal: on ? { condition: anyClick, within_days: JOURNEY_LIMITS.goalDays.default } : null, exit: on ? def.exit : { ...def.exit, on_goal: false } })}
      />
      {def.goal ? (
        <>
          <ConditionPicker label="The goal: they" value={def.goal.condition} onChange={(c) => setDef({ ...def, goal: { ...def.goal!, condition: c } })} emails lists={lists} names={names} />
          <Field label="Within, days of entering" hint="1 to 365.">
            <NumberInput value={String(def.goal.within_days)} min={JOURNEY_LIMITS.goalDays.min} max={JOURNEY_LIMITS.goalDays.max} onValueChange={(v) => setDef({ ...def, goal: { ...def.goal!, within_days: num(v, JOURNEY_LIMITS.goalDays.min, JOURNEY_LIMITS.goalDays.max, def.goal!.within_days) } })} />
          </Field>
        </>
      ) : null}
    </div>
  );
}

export function SettingsInspector({
  def,
  setDef,
  lists,
  started,
  name,
  description,
  setName,
  setDescription,
}: Part & { name: string; description: string; setName: (v: string) => void; setDescription: (v: string) => void }) {
  const zones = useMemo(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    return all.includes(def.time_zone) ? all : [def.time_zone, ...all];
  }, [def.time_zone]);
  return (
    <div className="growth-stack">
      <Field label="Name" hint="Only your team sees it." required>
        <Input value={name} maxLength={JOURNEY_LIMITS.name} onValueChange={setName} />
      </Field>
      <Field label="Description" optional>
        <Textarea value={description} rows={2} autoGrow maxLength={JOURNEY_LIMITS.description} onValueChange={setDescription} />
      </Field>
      <Field label="Topic" hint={started ? "Fixed once it started: duplicate it to send on another topic." : "Every email of the journey goes out on it, and only to people subscribed to it."}>
        <Select value={def.topic_id ?? ""} disabled={started} onChange={(e) => setDef({ ...def, topic_id: e.currentTarget.value || null })}>
          {def.topic_id ? null : <option value="">Choose a topic</option>}
          {lists.topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="From" hint="Each email may name its own sender.">
        <Select value={def.sender_id ?? ""} onChange={(e) => setDef({ ...def, sender_id: e.currentTarget.value || null })} search={false}>
          <option value="">This server's default sender</option>
          {lists.senders.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Time zone" hint="Its waits until a time, its daily looks and its dates read in it.">
        <Select value={def.time_zone} onChange={(e) => setDef({ ...def, time_zone: e.currentTarget.value })}>
          {zones.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Daily entry limit" hint="People a day (UTC) who may enter; more wait for a person to let them in. 1 to 10,000.">
        <NumberInput
          value={String(def.entry.daily_limit)}
          min={JOURNEY_LIMITS.dailyLimit.min}
          max={JOURNEY_LIMITS.dailyLimit.max}
          onValueChange={(v) => setDef({ ...def, entry: { ...def.entry, daily_limit: num(v, JOURNEY_LIMITS.dailyLimit.min, JOURNEY_LIMITS.dailyLimit.max, def.entry.daily_limit) } })}
        />
      </Field>
      <RadioCards
        legend="Someone who finished or left"
        value={def.entry.reentry}
        onValueChange={(v) => setDef({ ...def, entry: { ...def.entry, reentry: v === "again" ? "again" : "never" } })}
        options={[
          { value: "never", label: "Never enters again", description: "One pass each, ever." },
          { value: "again", label: "May enter again", description: "Once the days below have passed since their last pass ended." },
        ]}
      />
      {def.entry.reentry === "again" ? (
        <Field label="Days before they may enter again" hint="0 to 3,650.">
          <NumberInput
            value={String(def.entry.reentry_after_days)}
            min={JOURNEY_LIMITS.reentryDays.min}
            max={JOURNEY_LIMITS.reentryDays.max}
            onValueChange={(v) => setDef({ ...def, entry: { ...def.entry, reentry_after_days: num(v, JOURNEY_LIMITS.reentryDays.min, JOURNEY_LIMITS.reentryDays.max, def.entry.reentry_after_days) } })}
          />
        </Field>
      ) : null}
    </div>
  );
}
