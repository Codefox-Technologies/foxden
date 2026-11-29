"use client";

import { Field, Input, Textarea } from "@/packages/brand/react/controls";
import { Segmented } from "@/packages/brand/react/Filter";
import type { OpensFor } from "@/lib/db/schema";
import type { GateDeal } from "@/lib/rooms/gate/screens";
import { OPENS_FOR_WORDS } from "@/lib/rooms/gate/words";
import styles from "../gate.module.css";

/** What every kind's form is handed: its current settings (null for a new step), and what the room offers. */
export interface StepFieldsProps {
  config: Record<string, unknown> | null;
  docs: Array<{ id: string; title: string; space: string }>;
  people: Array<{ id: string; name: string; email: string }>;
  /** The room's invitees (a step that names one: Corsac's signatory). */
  invitees: Array<{ id: string; name: string; email: string }>;
  owner: { id: string; name: string };
  dealLinked: boolean;
  /** The room's Fennec deal as its Gate tab read it: its paper kinds, or why it could not be read; null with no deal or no Fennec. */
  deal: GateDeal | null;
  /** The kind's own heading, shown as the placeholder. */
  title: string;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The visitor's heading and introduction, any step's to set. */
export function Wording({ config, title }: Pick<StepFieldsProps, "config" | "title">) {
  return (
    <>
      <Field label="Heading visitors see (optional)" hint={`Blank: "${title}".`}>
        <Input name="title" maxLength={120} placeholder={title} defaultValue={str(config?.title)} autoComplete="off" />
      </Field>
      <Field label="What to tell them first (optional)" hint="A line or two above the step: why you ask, and what happens next.">
        <Textarea name="intro" maxLength={1000} rows={2} defaultValue={str(config?.intro)} />
      </Field>
    </>
  );
}

/** Whom the step opens the room for: a choice where the kind offers one, a line saying so where it does not. */
export function OpensForField({ choices, value }: { choices: readonly OpensFor[]; value: OpensFor }) {
  if (choices.length < 2)
    return (
      <p className={styles.fact}>
        <strong>Opens the room for:</strong> {OPENS_FOR_WORDS[value].label.toLowerCase()}. {OPENS_FOR_WORDS[value].hint}
      </p>
    );
  return (
    <div className={styles.opensFor}>
      <span className="fx-label" aria-hidden="true">Opens the room for</span>
      <Segmented label="Opens the room for" name="opensFor" defaultValue={value} options={choices.map((c) => ({ value: c, label: OPENS_FOR_WORDS[c].label }))} />
      <p className="fx-hint">{OPENS_FOR_WORDS.everyone.hint} {OPENS_FOR_WORDS.each_person.hint}</p>
    </div>
  );
}

/** A labelled checkbox with a hint, as the rooms screens draw them. */
export function Choice({ name, label, hint, defaultChecked }: { name: string; label: string; hint?: string; defaultChecked?: boolean }) {
  return (
    <label className={styles.choice}>
      <input type="checkbox" name={name} defaultChecked={defaultChecked} />
      <span className={styles.choiceText}>
        <span className={styles.choiceLabel}>{label}</span>
        {hint && <span className="fx-hint">{hint}</span>}
      </span>
    </label>
  );
}
