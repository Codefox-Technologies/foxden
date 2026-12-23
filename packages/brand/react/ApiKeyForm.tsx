"use client";

import { useState, type ReactNode, type Ref } from "react";
import type { ActionState } from "../../shared/src/http/action";
import { ActionForm, SubmitButton, type ActionMessage } from "./ActionForm";
import { buttonClass, Select } from "./controls";
import { SecretReveal } from "./copy";
import { Field } from "./Form";
import { FormActions } from "./FormLayout";
import { Input } from "./inputs";
import { Alert } from "./Notice";

/** What a create action answers: the suite's `ActionState`, with the new secret, shown this once. */
export type SecretState = ActionState & { secret?: string };

/** A form's refusal as the library's danger notice, which takes the focus; a notice as a polite success line. */
export function secretFormMessage({ tone, text, ref }: ActionMessage) {
  return (
    <Alert ref={ref as Ref<HTMLDivElement>} tone={tone === "error" ? "danger" : "success"} live={tone === "error" ? "assertive" : "polite"}>
      {text}
    </Alert>
  );
}

/**
 * A form that makes a secret once (an API key, a webhook's signing secret): the product's fields, its submit button,
 * and the secret the action answers with, drawn above the fields by `SecretReveal` until the next submit. Shared by
 * `ApiKeyForm` and `WebhookForm`.
 */
export function SecretForm<S extends SecretState>({
  action,
  submit,
  pending,
  created,
  children,
}: {
  /** The product's action: answers `{ secret }` once it has made one, or `{ error }`. */
  action: (prev: S, formData: FormData) => Promise<S>;
  /** The submit button's words ("Create key"). */
  submit: string;
  /** The submit button's words while the action runs ("Creating…"). */
  pending: string;
  /** Said before the warning to store the secret now ("Key created."). */
  created: ReactNode;
  /** The product's fields. */
  children: ReactNode;
}) {
  const [secret, setSecret] = useState<string | null>(null);
  return (
    <ActionForm
      action={action}
      className="fx-secret-form"
      messageAt="end"
      renderMessage={secretFormMessage}
      onSubmit={() => setSecret(null)}
      onSuccess={(state) => setSecret(state.secret ?? null)}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel={pending}>
            {submit}
          </SubmitButton>
        </FormActions>
      }
    >
      {secret ? <SecretReveal secret={secret} note={created} /> : null}
      {children}
    </ActionForm>
  );
}

/** The words of the key form. Defaults are the suite's. */
export interface ApiKeyFormWords {
  label: string;
  scope: string;
  submit: string;
  pending: string;
  created: string;
}

const WORDS: ApiKeyFormWords = { label: "Label", scope: "Scope", submit: "Create key", pending: "Creating…", created: "Key created." };

export interface ApiKeyFormProps<S extends SecretState> {
  /** The product's create action: reads `label` and `scope` (and any field in `children`), answers `{ secret }` or `{ error }`. */
  action: (prev: S, formData: FormData) => Promise<S>;
  /** The scopes a key can have, narrowest first; the first is chosen. */
  scopes: readonly { value: string; label: string }[];
  /** What the scope choice means, under its label. */
  scopeHint?: ReactNode;
  /** What the label is for, under it. */
  labelHint?: ReactNode;
  /** An example label, in the empty field. */
  labelPlaceholder?: string;
  /** The longest label the product stores. */
  labelMaxLength?: number;
  /** The product's own fields after the scope (when the key expires). */
  children?: ReactNode;
  /** The product's own words where they differ from the suite's. */
  words?: Partial<ApiKeyFormWords>;
}

/**
 * Make an API key: a label, a scope, the product's own fields, and the key the action answers with, shown once above
 * the fields. The product keeps its own action and permissions; `ApiKeysPanel` lists what it makes.
 */
export function ApiKeyForm<S extends SecretState>({ action, scopes, scopeHint, labelHint, labelPlaceholder, labelMaxLength, children, words: own }: ApiKeyFormProps<S>) {
  const w = { ...WORDS, ...own };
  return (
    <SecretForm action={action} submit={w.submit} pending={w.pending} created={w.created}>
      <Field label={w.label} hint={labelHint} required>
        <Input name="label" placeholder={labelPlaceholder} maxLength={labelMaxLength} autoComplete="off" />
      </Field>
      <Field label={w.scope} hint={scopeHint}>
        <Select name="scope" defaultValue={scopes[0]?.value}>
          {scopes.map((scope) => (
            <option key={scope.value} value={scope.value}>
              {scope.label}
            </option>
          ))}
        </Select>
      </Field>
      {children}
    </SecretForm>
  );
}
