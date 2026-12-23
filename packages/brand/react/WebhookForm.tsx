"use client";

import type { ReactNode } from "react";
import { SecretForm, type SecretState } from "./ApiKeyForm";
import { CheckboxGroup } from "./Choice";
import { Field } from "./Form";
import { Input } from "./inputs";

/** The words of the endpoint form. Defaults are the suite's. */
export interface WebhookFormWords {
  url: string;
  events: string;
  submit: string;
  pending: string;
  created: string;
}

const WORDS: WebhookFormWords = { url: "Endpoint URL", events: "Events", submit: "Register endpoint", pending: "Registering…", created: "Endpoint registered. This is its signing secret." };

export interface WebhookFormProps<S extends SecretState> {
  /** The product's register action: reads `url` and every ticked `events`, answers `{ secret }` or `{ error }`. */
  action: (prev: S, formData: FormData) => Promise<S>;
  /** The events an endpoint can be sent, in the product's words; `value` is the event name an integration matches. */
  events: readonly { value: string; label: ReactNode }[];
  /** The events ticked to begin with. */
  defaultEvents?: readonly string[];
  /** What the address must be, under its label. */
  urlHint?: ReactNode;
  /** An example address, in the empty field. */
  urlPlaceholder?: string;
  /** The product's own words where they differ from the suite's. */
  words?: Partial<WebhookFormWords>;
}

/**
 * Register an outgoing webhook endpoint: its address, the events it is sent, and the signing secret the action
 * answers with, shown once above the fields. The product keeps its own action (and its guard against private
 * addresses); `WebhooksPanel` lists what it registers.
 */
export function WebhookForm<S extends SecretState>({ action, events, defaultEvents, urlHint, urlPlaceholder, words: own }: WebhookFormProps<S>) {
  const w = { ...WORDS, ...own };
  return (
    <SecretForm action={action} submit={w.submit} pending={w.pending} created={w.created}>
      <Field label={w.url} hint={urlHint} required>
        <Input name="url" type="url" placeholder={urlPlaceholder} autoComplete="off" />
      </Field>
      <CheckboxGroup className="fx-secret-form-events" legend={w.events} name="events" defaultValue={defaultEvents ? [...defaultEvents] : undefined} options={[...events]} />
    </SecretForm>
  );
}
