"use client";

import { useState } from "react";
import { PaletteItem, PaletteTiles } from "@/packages/brand/react/Builder";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/packages/brand/react/Popover";
import { MERGE_FIELD_WORDS } from "@/lib/outbound/words";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { MERGE_FIELDS, NEEDS_FALLBACK, SEQUENCE_LIMITS, type EmailStep, type SequenceStep, type SequenceStepKind, type VariantKey } from "@/lib/outbound/definition";
import { stepMark } from "./flow";
import { EmailPreview, type PreviewPerson } from "./EmailPreview";

const ADD: Readonly<Record<SequenceStepKind, { label: string; about: string }>> = {
  email: { label: "Email", about: "A plain email from the person's mailbox owner: a new thread, or in the first one's." },
  call: { label: "Call in Phone", about: "The person goes on a call list in Phone, where every dial is decided." },
  linkedin: { label: "LinkedIn, by hand", about: "A note the member sends themselves, from their own profile: nothing here ever touches LinkedIn." },
  whatsapp: { label: "WhatsApp", about: "An approved template sent through Support, only to people who agreed to hear from you there." },
  task: { label: "Task", about: "Anything else a member does by hand, in their Today." },
};

const clamp = (v: string, min: number, max: number, was: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : was;
};

export function AddStepChooser({ where, onAdd, first }: { where: string; onAdd: (kind: SequenceStepKind) => void; first: boolean }) {
  return (
    <div className="growth-stack">
      <p className="growth-muted">{where}</p>
      <PaletteTiles label="Add a step">
        {(Object.keys(ADD) as SequenceStepKind[]).map((kind) => {
          const off = first && kind !== "email" && kind !== "linkedin";
          return <PaletteItem key={kind} variant="tile" label={ADD[kind].label} hint={off ? "A sequence starts with an email or a LinkedIn note." : ADD[kind].about} icon={stepMark(kind, 16)} disabled={off} onInsert={() => onAdd(kind)} />;
        })}
      </PaletteTiles>
    </div>
  );
}

/** Each puts its field (with a fallback where a person may lack it) at the end of the text. */
function FieldMenu({ onPick }: { onPick: (token: string) => void }) {
  return (
    <Menu>
      <MenuTrigger className={buttonClass({ variant: "secondary", size: "sm" })}>
        <Icon name="plus" /> Insert a field
      </MenuTrigger>
      <MenuContent align="start" aria-label="Insert a field">
        {MERGE_FIELDS.map((f) => (
          <MenuItem key={f} onSelect={() => onPick(NEEDS_FALLBACK.has(f) ? `{{${f}|${f === "first_name" ? "there" : ""}}}` : `{{${f}}}`)}>
            {MERGE_FIELD_WORDS[f]}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function EmailInspector({ step, first, onChange, person }: { step: EmailStep; first: boolean; onChange: (next: SequenceStep) => void; person: PreviewPerson }) {
  const versions: VariantKey[] = ["a", ...(step.variants ?? []).map((v) => v.key)];
  const [chosen, setTab] = useState<VariantKey>("a");
  const tab: VariantKey = versions.includes(chosen) ? chosen : "a";
  const current = tab === "a" ? { subject: step.subject, body: step.body } : step.variants!.find((v) => v.key === tab)!;
  const setCurrent = (patch: Partial<{ subject: string | null; body: string }>) => {
    if (tab === "a") onChange({ ...step, ...patch });
    else onChange({ ...step, variants: step.variants!.map((v) => (v.key === tab ? { ...v, ...patch } : v)) });
  };
  const addVersion = () => {
    const key: "b" | "c" = versions.includes("b") ? "c" : "b";
    onChange({ ...step, variants: [...(step.variants ?? []), { key, subject: step.thread === "new" ? step.subject : null, body: step.body }] });
    setTab(key);
  };
  const removeVersion = () => {
    onChange({ ...step, variants: (step.variants ?? []).filter((v) => v.key !== tab) });
    setTab("a");
  };
  return (
    <div className="growth-stack">
      {first ? null : (
        <Segmented
          label="Thread"
          value={step.thread}
          onValueChange={(v) => onChange({ ...step, thread: v === "same" ? "same" : "new", subject: v === "same" ? null : (step.subject ?? "") })}
          options={[
            { value: "new", label: "A new thread" },
            { value: "same", label: "In the first email's thread" },
          ]}
        />
      )}
      {versions.length > 1 ? (
        <Segmented label="Versions to try" value={tab} onValueChange={(v) => setTab(v as VariantKey)} options={versions.map((k) => ({ value: k, label: k === "a" ? "A, the main" : k.toUpperCase() }))} />
      ) : null}
      {step.thread === "new" ? (
        <Field label="Subject" hint="Short and plain: never one that pretends to be a reply.">
          <Input value={current.subject ?? ""} maxLength={SEQUENCE_LIMITS.subject} onValueChange={(subject) => setCurrent({ subject })} />
        </Field>
      ) : (
        <p className="growth-muted">It goes as a reply in the first email&apos;s thread: "Re:" and the person&apos;s own subject.</p>
      )}
      <Field label="The email" hint="Plain text. A field a person may lack takes a fallback: {{first_name|there}}.">
        <Textarea value={current.body} rows={8} autoGrow maxRows={18} showCount maxLength={SEQUENCE_LIMITS.body} onValueChange={(body) => setCurrent({ body })} />
      </Field>
      <FieldMenu onPick={(token) => setCurrent({ body: `${current.body}${current.body.endsWith(" ") || !current.body ? "" : " "}${token}` })} />
      <div className="growth-inline">
        {versions.length <= SEQUENCE_LIMITS.versions ? (
          <Button size="sm" variant="secondary" type="button" leading={<Icon name="plus" />} onClick={addVersion}>
            Add a version to try
          </Button>
        ) : null}
        {tab !== "a" ? (
          <Button size="sm" variant="ghost" type="button" onClick={removeVersion}>
            Take version {tab.toUpperCase()} out
          </Button>
        ) : null}
      </div>
      <EmailPreview subject={step.thread === "new" ? (current.subject ?? "") : null} body={current.body} person={person} />
    </div>
  );
}

export function StepInspector({ step, index, onChange, person }: { step: SequenceStep; index: number; onChange: (next: SequenceStep) => void; person: PreviewPerson }) {
  const days =
    index === 0 ? (
      <p className="growth-muted">Day 1: it goes as soon as a person is let in, in their window.</p>
    ) : (
      <Field label="Business days after the step before" hint={`0 to ${SEQUENCE_LIMITS.afterDays}; weekends do not count.`}>
        <NumberInput value={String(step.after_days)} min={0} max={SEQUENCE_LIMITS.afterDays} onValueChange={(v) => onChange({ ...step, after_days: clamp(v, 0, SEQUENCE_LIMITS.afterDays, step.after_days) })} />
      </Field>
    );
  let fields;
  switch (step.kind) {
    case "email":
      fields = <EmailInspector step={step} first={index === 0} onChange={onChange} person={person} />;
      break;
    case "call":
      fields = (
        <div className="growth-stack">
          <Field label="What the caller reads" hint="Why now and the email that went go with it. Only people with a number in Customers are called.">
            <Textarea value={step.note} rows={3} autoGrow maxLength={SEQUENCE_LIMITS.note} onValueChange={(note) => onChange({ ...step, note })} />
          </Field>
        </div>
      );
      break;
    case "linkedin": {
      const max = step.action === "connect" ? SEQUENCE_LIMITS.connect : SEQUENCE_LIMITS.message;
      fields = (
        <div className="growth-stack">
          <Segmented
            label="What it is"
            value={step.action}
            onValueChange={(v) => onChange({ ...step, action: v === "message" ? "message" : "connect" })}
            options={[
              { value: "connect", label: "A connection request" },
              { value: "message", label: "A message, once connected" },
            ]}
          />
          <Field label={step.action === "connect" ? "The note" : "The message"} hint={step.action === "connect" ? "No pitch and no link in a connection note." : "It opens only once the member says they are connected."}>
            <Textarea value={step.text} rows={4} autoGrow showCount maxLength={max} onValueChange={(text) => onChange({ ...step, text })} />
          </Field>
          <Field label="Due within, in days">
            <NumberInput value={String(step.due_within_days)} min={1} max={SEQUENCE_LIMITS.dueWithin} onValueChange={(v) => onChange({ ...step, due_within_days: clamp(v, 1, SEQUENCE_LIMITS.dueWithin, step.due_within_days) })} />
          </Field>
          <p className="growth-muted">It waits in the member&apos;s Today: they copy the note and send it from their own profile.</p>
        </div>
      );
      break;
    }
    case "whatsapp":
      fields = (
        <div className="growth-stack">
          <div className="growth-inline">
            <Field label="Template">
              <Input value={step.template.name} onValueChange={(name) => onChange({ ...step, template: { ...step.template, name } })} />
            </Field>
            <Field label="Language">
              <Input value={step.template.language} onValueChange={(language) => onChange({ ...step, template: { ...step.template, language } })} />
            </Field>
          </div>
          <p className="growth-muted">Only approved templates go, from your number in Support, and only to people who agreed to hear from you on WhatsApp.</p>
        </div>
      );
      break;
    case "task":
      fields = (
        <div className="growth-stack">
          <Field label="What to do">
            <Textarea value={step.words} rows={3} autoGrow maxLength={SEQUENCE_LIMITS.task} onValueChange={(words) => onChange({ ...step, words })} />
          </Field>
          <Field label="Due within, in days">
            <NumberInput value={String(step.due_within_days)} min={1} max={SEQUENCE_LIMITS.dueWithin} onValueChange={(v) => onChange({ ...step, due_within_days: clamp(v, 1, SEQUENCE_LIMITS.dueWithin, step.due_within_days) })} />
          </Field>
        </div>
      );
      break;
  }
  return (
    <div className="growth-stack">
      {days}
      {fields}
    </div>
  );
}
