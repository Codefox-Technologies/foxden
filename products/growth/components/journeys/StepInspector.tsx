"use client";

import { useState } from "react";
import { PaletteItem, PaletteTiles } from "@/packages/brand/react/Builder";
import { Switch } from "@/packages/brand/react/Choice";
import { Segmented } from "@/packages/brand/react/Filter";
import { Button, Select } from "@/packages/brand/react/controls";
import { TimeInput } from "@/packages/brand/react/DateField";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { Slider } from "@/packages/brand/react/Slider";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { JOURNEY_LIMITS, WAIT_UNITS, WEEKDAYS, type EmailStep, type SplitStep, type Step, type StepKind, type WaitStep, type WaitUnit, type Weekday } from "@/lib/journeys/definition";
import type { SplitShape } from "@/lib/journeys/edit";
import { STEP_GROUPS, STEP_KIND_LIST } from "@/lib/journeys/kinds";
import { laneWords, waitWords, type Names } from "@/lib/journeys/words";
import { ConditionPicker } from "./ConditionPicker";
import { FieldInspector, FennecTaskInspector, NotifyInspector, OutreachInspector, TagInspector, TopicOffInspector, TopicOnInspector, WebhookInspector } from "./inspectors/actions";
import type { EditorLists } from "./JourneySettings";
import { WaitForInspector } from "@/components/scoring/WaitForInspector";

const DAY_WORDS: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const UNIT_WORDS: Record<WaitUnit, string> = { hours: "hours", days: "days", weeks: "weeks" };

const ADD_ABOUT: Record<StepKind, string> = {
  email: "One email, under the same consent, limits and pauses as the Emails page's.",
  wait: "A while, or until a weekday at a time.",
  wait_for: "Until they do something, or reach a score, at most a while: two lanes, did it or not.",
  branch: "Two lanes by a condition, which join again below it.",
  split: "Two paths by share, the same path for a person every time.",
  tag: "Add tags to them, or take tags off.",
  topic_off: "Take them off a topic, recorded as this journey's doing.",
  topic_on: "Put them on a topic as existing customers; never anyone who left it.",
  field: "Set one of their attributes, or clear it.",
  notify: "A note in a member's bell when someone gets here.",
  fennec_task: "A task on them in Customers, for their deal's owner or a member.",
  webhook: "A signed post of their details to your own system.",
  outreach: "Add them to an outreach sequence, within its daily limit.",
  end: "Their pass ends here: nothing after it in this lane is reached.",
};

/** A kind that cannot go here is drawn disabled, with why under its group. */
export function AddStepChooser({ onAdd, where, disabled = {} }: { onAdd: (kind: StepKind, opts?: { split?: SplitShape }) => void; where?: string; disabled?: Partial<Record<StepKind, string>> }) {
  const [shape, setShape] = useState<SplitShape>("two");
  return (
    <div className="growth-stack">
      {where ? <p className="growth-muted">{where}</p> : null}
      {STEP_GROUPS.map((g) => {
        const kinds = STEP_KIND_LIST.filter((k) => k.group === g.id);
        if (!kinds.length) return null;
        const why = kinds.flatMap((k) => (disabled[k.kind] ? [`${k.label}: ${disabled[k.kind]}`] : []));
        return (
          <section key={g.id} className="growth-journey-add-group" aria-label={g.label}>
            <h3 className="growth-ins-label">{g.label}</h3>
            <PaletteTiles label={g.label}>
              {kinds.map((k) => (
                <PaletteItem
                  key={k.kind}
                  variant="tile"
                  label={k.label}
                  hint={disabled[k.kind] ?? ADD_ABOUT[k.kind]}
                  icon={k.kind === "fennec_task" ? <SuiteHead app="fennec" size={16} /> : <Icon name={k.icon} />}
                  disabled={Boolean(disabled[k.kind])}
                  onInsert={() => onAdd(k.kind, k.kind === "split" ? { split: shape } : undefined)}
                />
              ))}
            </PaletteTiles>
            {g.id === "decide" && !disabled.split ? (
              <Segmented
                label="A new split"
                value={shape}
                onValueChange={(v) => setShape(v as SplitShape)}
                options={[
                  { value: "two", label: "Two paths" },
                  { value: "keep_out", label: "Keep some out" },
                ]}
              />
            ) : null}
            {why.map((w) => (
              <p key={w} className="growth-muted">
                {w}
              </p>
            ))}
          </section>
        );
      })}
    </div>
  );
}

export function StepInspector({
  step,
  onChange,
  names,
  lists,
  emailsBefore,
  preview,
  saved,
  onEditEmail,
  onSendTest,
  testing,
  mailOn,
  topicId,
  journey,
}: {
  step: Step;
  onChange: (next: Step) => void;
  names: Names;
  lists: EditorLists;
  /** Those before it on its path. */
  emailsBefore: ReadonlyArray<{ id: string; label: string }>;
  /** As a reader would get it, or null for one not saved yet. */
  preview: string | null;
  /** The step is in the saved draft (an email page exists for it). */
  saved: boolean;
  onEditEmail: () => void;
  onSendTest: () => void;
  testing: boolean;
  mailOn: boolean;
  /** The journey's own topic. */
  topicId: string | null;
  journey: { id: string; name: string };
}) {
  if (step.kind === "webhook") return <WebhookInspector step={step} onChange={onChange} lists={lists} topicId={topicId} journey={journey} />;
  if (step.kind === "tag") return <TagInspector step={step} onChange={onChange} lists={lists} topicId={topicId} />;
  if (step.kind === "topic_on") return <TopicOnInspector step={step} onChange={onChange} lists={lists} topicId={topicId} />;
  if (step.kind === "topic_off") return <TopicOffInspector step={step} onChange={onChange} lists={lists} topicId={topicId} />;
  if (step.kind === "field") return <FieldInspector step={step} onChange={onChange} lists={lists} topicId={topicId} />;
  if (step.kind === "notify") return <NotifyInspector step={step} onChange={onChange} lists={lists} topicId={topicId} />;
  if (step.kind === "fennec_task") return <FennecTaskInspector step={step} onChange={onChange} lists={lists} topicId={topicId} />;
  if (step.kind === "outreach") return <OutreachInspector step={step} onChange={onChange} lists={lists} topicId={topicId} />;
  if (step.kind === "email") return <EmailInspector step={step} onChange={onChange} lists={lists} preview={preview} saved={saved} onEditEmail={onEditEmail} onSendTest={onSendTest} testing={testing} mailOn={mailOn} />;
  if (step.kind === "wait") return <WaitInspector step={step} onChange={onChange} names={names} />;
  if (step.kind === "wait_for") return <WaitForInspector step={step} onChange={onChange} scoring={lists.scoring} />;
  if (step.kind === "split") return <SplitInspector step={step} onChange={onChange} />;
  if (step.kind === "branch") {
    const lanes = laneWords(step.condition);
    return (
      <div className="growth-stack">
        <ConditionPicker label="Takes the yes lane when they" value={step.condition} onChange={(condition) => onChange({ ...step, condition })} emails lists={{ ...lists, emails: emailsBefore }} names={names} />
        <p className="growth-muted">
          Its lanes read "{lanes.yes}" and "{lanes.no}". Both join again below it.
        </p>
        <Field label="Label" optional>
          <Input value={step.label} maxLength={JOURNEY_LIMITS.label} onValueChange={(label) => onChange({ ...step, label })} />
        </Field>
      </div>
    );
  }
  return (
    <div className="growth-stack">
      <p className="growth-muted">Their pass ends here. Anything after it in this lane is never reached.</p>
      <Field label="Label" optional>
        <Input value={step.label} maxLength={JOURNEY_LIMITS.label} onValueChange={(label) => onChange({ ...step, label })} />
      </Field>
    </div>
  );
}

function EmailInspector({
  step,
  onChange,
  lists,
  preview,
  saved,
  onEditEmail,
  onSendTest,
  testing,
  mailOn,
}: {
  step: EmailStep & { preheader?: string };
  onChange: (next: Step) => void;
  lists: EditorLists;
  preview: string | null;
  saved: boolean;
  onEditEmail: () => void;
  onSendTest: () => void;
  testing: boolean;
  mailOn: boolean;
}) {
  return (
    <div className="growth-stack">
      <Field label="Label" hint="Its name on the path and in the results.">
        <Input value={step.label} maxLength={JOURNEY_LIMITS.label} onValueChange={(label) => onChange({ ...step, label })} />
      </Field>
      <Field label="Subject" required>
        <Input value={step.subject} maxLength={JOURNEY_LIMITS.subject} onValueChange={(subject) => onChange({ ...step, subject })} />
      </Field>
      <Field label="Preview line" optional hint="Shown after the subject in most inboxes.">
        <Input value={step.preheader ?? ""} maxLength={150} onValueChange={(preheader) => onChange({ ...step, preheader } as Step)} />
      </Field>
      {lists.frequencyCap || step.past_cap ? (
        <Switch
          checked={step.past_cap === true}
          label="Send even to people at the frequency cap"
          description={`${lists.frequencyCap ? `The limit is ${lists.frequencyCap}. ` : ""}Off: someone at it waits for this email until they are under it. On: it goes at once, and still counts.`}
          onCheckedChange={(on) => {
            const { past_cap: _was, ...rest } = step;
            onChange(on ? { ...rest, past_cap: true } : rest);
          }}
        />
      ) : null}
      <Field label="From">
        <Select value={step.sender_id ?? ""} onChange={(e) => onChange({ ...step, sender_id: e.currentTarget.value || null })} search={false}>
          <option value="">The journey's sender</option>
          {lists.senders.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </Select>
      </Field>
      {preview ? (
        <div className="growth-journey-preview">
          <PreviewFrame html={preview} title={`${step.label}, as a reader would see it`} scale={0.5} height={300} />
        </div>
      ) : (
        <p className="growth-muted">A new email starts from the plain letter. Save to write it.</p>
      )}
      <div className="growth-actions">
        <Button variant="secondary" onClick={onEditEmail} leading={<Icon name="pencil" />}>
          {saved ? "Edit email" : "Save and edit email"}
        </Button>
        <Button onClick={onSendTest} loading={testing} disabled={!saved || !mailOn} leading={<Icon name="send" />}>
          Send me a test
        </Button>
      </div>
    </div>
  );
}

function SplitInspector({ step, onChange }: { step: SplitStep; onChange: (next: Step) => void }) {
  const [a, b] = step.lanes;
  const setShare = (share: number) => {
    const n = Math.min(JOURNEY_LIMITS.share.max, Math.max(JOURNEY_LIMITS.share.min, Math.round(share)));
    onChange({ ...step, lanes: [{ ...a, share: n }, { ...b, share: 100 - n }] });
  };
  const setLabel = (i: 0 | 1, label: string) => onChange({ ...step, lanes: i === 0 ? [{ ...a, label }, b] : [a, { ...b, label }] });
  return (
    <div className="growth-stack">
      <Slider label={`${a.label || "Path A"}'s share`} value={a.share} min={JOURNEY_LIMITS.share.min} max={JOURNEY_LIMITS.share.max} step={1} format={(v) => `${v}%`} onValueChange={setShare} />
      <p className="growth-muted">
        {a.label || "Path A"} gets {a.share}%, {b.label || "Path B"} the other {b.share}%. Each person always gets the same path in this journey.
      </p>
      <div className="growth-inline">
        <Field label="Path A is called">
          <Input value={a.label} maxLength={JOURNEY_LIMITS.pathLabel} onValueChange={(v) => setLabel(0, v)} />
        </Field>
        <Field label="Path B is called">
          <Input value={b.label} maxLength={JOURNEY_LIMITS.pathLabel} onValueChange={(v) => setLabel(1, v)} />
        </Field>
      </div>
      <p className="growth-muted">Both paths join again below it. A path that ends in End keeps those people out of what follows: a control group.</p>
      <Field label="Label" optional>
        <Input value={step.label} maxLength={JOURNEY_LIMITS.label} onValueChange={(label) => onChange({ ...step, label })} />
      </Field>
    </div>
  );
}

function WaitInspector({ step, onChange, names }: { step: WaitStep; onChange: (next: Step) => void; names: Names }) {
  const mode = step.until ? "until" : "for";
  const set = (next: Pick<WaitStep, "for" | "until">) => onChange({ ...step, ...next, label: step.label === "Wait" || step.label === waitWords(step, names) ? "Wait" : step.label });
  return (
    <div className="growth-stack">
      <Segmented
        label="Wait"
        value={mode}
        onValueChange={(v) => (v === "until" ? set({ for: null, until: { days: ["mon", "tue", "wed", "thu", "fri"], time: "09:00" } }) : set({ for: { amount: 1, unit: "days" }, until: null }))}
        options={[
          { value: "for", label: "For a while" },
          { value: "until", label: "Until a day and time" },
        ]}
      />
      {step.for ? (
        <div className="growth-inline">
          <Field label="For">
            <NumberInput value={String(step.for.amount)} min={JOURNEY_LIMITS.waitAmount.min} max={JOURNEY_LIMITS.waitAmount.max} onValueChange={(v) => set({ for: { ...step.for!, amount: Math.min(JOURNEY_LIMITS.waitAmount.max, Math.max(1, Math.round(Number(v)) || 1)) }, until: null })} />
          </Field>
          <Field label="Of">
            <Select value={step.for.unit} onChange={(e) => set({ for: { ...step.for!, unit: e.currentTarget.value as WaitUnit }, until: null })}>
              {WAIT_UNITS.map((u) => (
                <option key={u} value={u}>
                  {UNIT_WORDS[u]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      ) : null}
      {step.until ? (
        <div className="growth-stack">
          <Field label="On" hint="The first of these days to come, at the time below.">
            <ToggleGroup
              type="multiple"
              label="Days"
              value={step.until.days}
              onValueChange={(v: string[]) => set({ for: null, until: { ...step.until!, days: WEEKDAYS.filter((d) => v.includes(d)) } })}
              items={WEEKDAYS.map((d) => ({ value: d, label: DAY_WORDS[d] }))}
            />
          </Field>
          <Field label="At" hint={`In ${names.zone}.`}>
            <TimeInput value={step.until.time} onValueChange={(v) => v && set({ for: null, until: { ...step.until!, time: v } })} />
          </Field>
        </div>
      ) : null}
      <p className="growth-muted">{waitWords(step, names)}.</p>
    </div>
  );
}
