"use client";

import { Person } from "@/packages/brand/react/Avatar";
import { CheckboxGroup } from "@/packages/brand/react/Choice";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Select } from "@/packages/brand/react/controls";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { MultiSelect, TagInput } from "@/packages/brand/react/TagInput";
import { LIMITS } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import { JOURNEY_LIMITS, SEND_PARTS, TASK_FIELDS, type FennecTaskStep, type FieldSet, type FieldStep, type NotifyStep, type SendPart, type Step, type TagStep, type TopicOffStep, type TopicOnStep, type WebhookStep, type OutreachStep } from "@/lib/journeys/definition";
import { SAMPLE_CONTACT, WEBHOOK_EVENT, webhookData } from "@/lib/journeys/webhook-body";
import type { EditorLists } from "../JourneySettings";

interface Props<S extends Step> {
  step: S;
  onChange: (next: Step) => void;
  lists: EditorLists;
  /** Taking people off the journey's own topic ends their pass. */
  topicId: string | null;
}

function Label({ step, onChange }: { step: Step; onChange: (next: Step) => void }) {
  return (
    <Field label="Label" optional>
      <Input value={step.label} maxLength={JOURNEY_LIMITS.label} onValueChange={(label) => onChange({ ...step, label })} />
    </Field>
  );
}

export function TagInspector({ step, onChange, lists }: Props<TagStep>) {
  return (
    <div className="growth-stack">
      <Segmented
        label="It"
        value={step.remove ? "off" : "add"}
        onValueChange={(v) => onChange({ ...step, remove: v === "off" })}
        options={[
          { value: "add", label: "Adds tags" },
          { value: "off", label: "Takes tags off" },
        ]}
      />
      <Field label="Tags" hint={`Up to ${JOURNEY_LIMITS.actionTags}. Someone who has them already is passed over.`} required>
        <TagInput value={step.tags} max={JOURNEY_LIMITS.actionTags} options={lists.tags.map((t) => ({ value: t, label: t }))} onValueChange={(tags) => onChange({ ...step, tags })} />
      </Field>
      <Label step={step} onChange={onChange} />
    </div>
  );
}

export function TopicOffInspector({ step, onChange, lists, topicId }: Props<TopicOffStep>) {
  const own = topicId !== null && step.topic_ids.includes(topicId);
  return (
    <div className="growth-stack">
      <Field label="Takes people off" hint={`Up to ${JOURNEY_LIMITS.actionTopics} topics.`} required>
        <MultiSelect value={step.topic_ids} max={JOURNEY_LIMITS.actionTopics} options={lists.topics.map((t) => ({ value: t.id, label: t.name }))} onValueChange={(topic_ids) => onChange({ ...step, topic_ids })} />
      </Field>
      <p className="growth-muted">Their consent history shows this journey did it, with its version and this step. A person may record their consent again if they ask.</p>
      {own ? <p className="growth-muted">This is the journey&apos;s own topic: people leave this journey when they are taken off it.</p> : null}
      <Label step={step} onChange={onChange} />
    </div>
  );
}

export function TopicOnInspector({ step, onChange, lists }: Props<TopicOnStep>) {
  return (
    <div className="growth-stack">
      <Field label="Puts people on" hint={`Up to ${JOURNEY_LIMITS.actionTopics} topics whose rule mails existing customers; a topic only for people who asked is not offered.`} required>
        <MultiSelect
          value={step.topic_ids}
          max={JOURNEY_LIMITS.actionTopics}
          options={lists.topics.filter((t) => lists.customerTopicIds.includes(t.id) || step.topic_ids.includes(t.id)).map((t) => ({ value: t.id, label: t.name }))}
          onValueChange={(topic_ids) => onChange({ ...step, topic_ids })}
        />
      </Field>
      <p className="growth-muted">As existing customers: their consent history shows the basis and that this journey did it, with its version and this step. Never anyone who left the topic or is on the do-not-mail list: their own no stands.</p>
      <p className="growth-muted">Joining a topic can start another journey that waits for it.</p>
      <Label step={step} onChange={onChange} />
    </div>
  );
}

const SET_WORDS: Record<FieldSet["to"], string> = { text: "Text", today: "Today's date", clear: "Clear" };

export function FieldInspector({ step, onChange, lists }: Props<FieldStep>) {
  const set = (to: FieldSet["to"]) => onChange({ ...step, set: to === "text" ? { to, value: step.set.to === "text" ? step.set.value : "" } : { to } });
  return (
    <div className="growth-stack">
      <Field label="Attribute" hint="One of their attributes, by its name: one in use, or a new one." required>
        <Combobox value={step.attribute_key} allowCustom options={lists.attributeKeys.map((k) => ({ value: k, label: k }))} onValueChange={(attribute_key) => onChange({ ...step, attribute_key: attribute_key.slice(0, LIMITS.attributeKey) })} />
      </Field>
      <Segmented label="Set it to" value={step.set.to} onValueChange={(v) => set(v as FieldSet["to"])} options={(["text", "today", "clear"] as const).map((to) => ({ value: to, label: SET_WORDS[to] }))} />
      {step.set.to === "text" ? (
        <Field label="Text" required>
          <Input value={step.set.value} maxLength={LIMITS.attributeValue} onValueChange={(value) => onChange({ ...step, set: { to: "text", value } })} />
        </Field>
      ) : (
        <p className="growth-muted">{step.set.to === "today" ? "The day they reach this step, as YYYY-MM-DD in the journey's time zone: a date rule or a date trigger can read it." : "The attribute is taken off them."}</p>
      )}
      <Label step={step} onChange={onChange} />
    </div>
  );
}

export function NotifyInspector({ step, onChange, lists }: Props<NotifyStep>) {
  const options = lists.members.map((m) => ({ value: m.id, label: m.name, detail: m.agent ? "An agent" : m.email }));
  return (
    <div className="growth-stack">
      <Field label="Tell" hint={`Up to ${JOURNEY_LIMITS.notifyMembers} people who use ${HEAD.place}.`} required>
        <MultiSelect
          value={step.member_ids}
          max={JOURNEY_LIMITS.notifyMembers}
          options={options}
          renderOption={(o) => <Person name={o.label} detail={o.detail} mark={o.detail === "An agent" ? <Icon name="bot" /> : undefined} />}
          onValueChange={(member_ids) => onChange({ ...step, member_ids })}
        />
      </Field>
      <Field label="Note" optional hint="What their bell says under the step's name.">
        <Textarea value={step.note} maxLength={JOURNEY_LIMITS.note} rows={2} autoGrow onValueChange={(note) => onChange({ ...step, note })} />
      </Field>
      <p className="growth-muted">The bell says which step was reached, never who: the link shows them. While a notice is unread, more people reaching the step add to its count.</p>
      <Label step={step} onChange={onChange} />
    </div>
  );
}

export function OutreachInspector({ step, onChange, lists }: Props<OutreachStep>) {
  const sequences = lists.scoring?.lists.sequences ?? [];
  return (
    <div className="growth-stack">
      <Field label="Sequence" required hint="They enter it as any journey's add does: within its daily limit, and only while its Start lets rules and journeys add people.">
        <Select value={step.sequence_id ?? ""} onChange={(e) => onChange({ ...step, sequence_id: e.currentTarget.value || null })} search={sequences.length > 8}>
          <option value="">Choose a sequence</option>
          {sequences.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Why now" optional hint="The reason line their first email may use. Left empty, it says what started the journey.">
        <Textarea value={step.reason} maxLength={JOURNEY_LIMITS.note} rows={2} autoGrow onValueChange={(reason) => onChange({ ...step, reason })} />
      </Field>
      <p className="growth-muted">Someone already in a sequence, or left out by its rules, is passed over. The frequency cap neither counts these emails nor waits for them.</p>
      <Label step={step} onChange={onChange} />
    </div>
  );
}

const TASK_DUE = [
  { value: "0", label: "By today's close" },
  { value: "1", label: "The next business day" },
  { value: "2", label: "In 2 business days" },
  { value: "3", label: "In 3 business days" },
  { value: "5", label: "In 5 business days" },
  { value: "10", label: "In 10 business days" },
];
const FIELD_LABELS: Record<(typeof TASK_FIELDS)[number], string> = { first_name: "First name", last_name: "Last name", email: "Email address", company: "Company", journey: "This journey's name" };

export function FennecTaskInspector({ step, onChange, lists }: Props<FennecTaskStep>) {
  const members = lists.members.filter((m) => !m.agent);
  const assign = step.assign;
  return (
    <div className="growth-stack">
      <Field label="Title" required hint="What the task says in Customers.">
        <Input value={step.title} maxLength={JOURNEY_LIMITS.taskTitle} onValueChange={(title) => onChange({ ...step, title })} />
      </Field>
      <Field label="Words" optional hint="Under the title. A link to this step is added for you.">
        <Textarea value={step.body} maxLength={JOURNEY_LIMITS.taskBody} rows={3} autoGrow onValueChange={(body) => onChange({ ...step, body })} />
      </Field>
      <Field label="Add a field" optional hint="Filled in from the person when they reach the step.">
        <Select value="" onChange={(e) => e.currentTarget.value && onChange({ ...step, title: `${step.title}${step.title.endsWith(" ") || !step.title ? "" : " "}{${e.currentTarget.value}}` })}>
          <option value="">Choose a field for the title</option>
          {TASK_FIELDS.map((f) => (
            <option key={f} value={f}>
              {FIELD_LABELS[f]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Due">
        <Select value={String(step.due_business_days)} onChange={(e) => onChange({ ...step, due_business_days: Number(e.currentTarget.value) })}>
          {(TASK_DUE.some((d) => d.value === String(step.due_business_days)) ? TASK_DUE : [...TASK_DUE, { value: String(step.due_business_days), label: `In ${step.due_business_days} business days` }]).map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </Select>
      </Field>
      <Segmented
        size="sm"
        label="For"
        value={assign.to}
        onValueChange={(to) => onChange({ ...step, assign: to === "member" ? { to: "member", member_id: members[0]?.id ?? null } : { to: "deal_owner" } })}
        options={[
          { value: "deal_owner", label: "The deal's owner" },
          { value: "member", label: "A member" },
        ]}
      />
      {assign.to === "member" ? (
        <Field label="Member" hint="While they are active in Customers; else it goes to the deal's owner.">
          <Select value={assign.member_id ?? ""} onChange={(e) => onChange({ ...step, assign: { to: "member", member_id: e.currentTarget.value || null } })}>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <p className="growth-muted">The owner of their most recently changed open deal in Customers, while they are active there; with none, the task is nobody's until someone takes it.</p>
      )}
      <p className="growth-muted">A person not in Customers is passed over. The task is made once per pass, however often it is sent.</p>
      <Label step={step} onChange={onChange} />
    </div>
  );
}

const PART_LABELS: Record<SendPart, string> = { email: "Email address", name: "Name", company: "Company", tags: "Tags", fennec_id: "Their id in Customers" };

export function WebhookInspector({ step, onChange, lists, journey }: Props<WebhookStep> & { journey: { id: string; name: string } }) {
  const chosen = lists.destinations.find((d) => d.id === step.destination_id) ?? null;
  // The body as it would be sent, for a made-up person: the four parts the sender writes itself, then the
  // step's own.
  const sample = JSON.stringify(
    { id: "dpo_...", type: WEBHOOK_EVENT, product: "growth", at: "2026-12-04T09:12:44.120Z", ...webhookData(step, { id: journey.id, name: journey.name, version: 1 }, SAMPLE_CONTACT) },
    null,
    2,
  );
  return (
    <div className="growth-stack">
      <Field label="Posts to" hint="A webhook a manager added on Settings, Connections." required>
        <Select value={step.destination_id ?? ""} onChange={(e) => onChange({ ...step, destination_id: e.currentTarget.value || null })} search={false}>
          <option value="">Choose a webhook</option>
          {lists.destinations.map((d) => (
            <option key={d.id} value={d.id} disabled={!d.on && d.id !== step.destination_id}>
              {d.name}, {d.host}
              {d.on ? "" : " (turned off)"}
            </option>
          ))}
        </Select>
      </Field>
      <CheckboxGroup
        legend="What it sends"
        hint={`Their id in ${HEAD.place} always goes. Nothing else of theirs leaves unless it is ticked here.`}
        value={step.send}
        onValueChange={(v: string[]) => onChange({ ...step, send: SEND_PARTS.filter((p) => v.includes(p)) })}
        options={SEND_PARTS.map((p) => ({ value: p, label: PART_LABELS[p] }))}
      />
      <Field label="Attributes it sends" optional hint={`Up to ${JOURNEY_LIMITS.webhookAttributes}, by name.`}>
        <TagInput value={step.attribute_keys} max={JOURNEY_LIMITS.webhookAttributes} options={lists.attributeKeys.map((k) => ({ value: k, label: k }))} onValueChange={(attribute_keys) => onChange({ ...step, attribute_keys })} />
      </Field>
      <div className="growth-stack-tight">
        <span className="growth-ins-label">What it sends, for a made-up person{chosen ? ` to ${chosen.host}` : ""}</span>
        <CodeBlock code={sample} language="json" copy />
        <p className="growth-muted">Signed as the suite signs its events: a receiver checks x-codefox-signature with the secret shown when the webhook was added. The person goes on at once; a refused post is tried again by itself for about a day.</p>
      </div>
      <Label step={step} onChange={onChange} />
    </div>
  );
}
