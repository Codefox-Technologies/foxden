"use client";

import { ActionForm } from "@/components/shell/answers";
import { Icon } from "@/packages/brand/react/icons";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { useState, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, Radio, RadioCards, RadioGroup } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions, FormSection } from "@/packages/brand/react/FormLayout";
import { Input, NumberInput, PasswordInput } from "@/packages/brand/react/inputs";
import { SearchSelect } from "@/packages/brand/react/SearchSelect";
import { toast } from "@/packages/brand/react/Toaster";
import type { MailServiceKind, MailServiceSettings } from "@/lib/db/schema/delivery";
import { KIND_WORDS, SES_REGIONS } from "@/lib/delivery/words";
import { HEAD } from "@/lib/brand/head";

type Kind = Exclude<MailServiceKind, "suite">;
type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

const KIND_LINES: Readonly<Record<Kind, string>> = {
  ses: "Amazon's own sending, with its reports through Amazon SNS.",
  postmark: "A Broadcasts stream on a Postmark server, with its webhooks.",
  smtp: "A relay you already have, over TLS or STARTTLS.",
};

/** `keep`: a change, where a blank secret keeps the saved one. */
function KindFields({ kind, settings, keep, practice }: { kind: Kind; settings?: MailServiceSettings; keep: boolean; practice: boolean }) {
  const secretHint = keep ? "Leave blank to keep the one saved." : "Pasted here once: it is never shown again.";
  const needSecret = !keep && !practice;
  if (kind === "ses") {
    return (
      <>
        <Field label="Region" hint="Where your Amazon SES account sends from." required>
          <SearchSelect name="region" className="fx-select" defaultValue={settings?.region ?? "eu-west-1"} required>
            {SES_REGIONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label} ({r.value})
              </option>
            ))}
          </SearchSelect>
        </Field>
        <Field label="Configuration set" hint={`The set ${HEAD.name} sends with; its event destination carries the reports.`} required>
          <Input name="configurationSet" required maxLength={64} defaultValue={settings?.configuration_set ?? ""} autoComplete="off" spellCheck={false} />
        </Field>
        <Field label="Access key id" hint={keep ? secretHint : "Of the IAM user with the policy shown."} required={needSecret}>
          <Input name="accessKeyId" maxLength={128} required={needSecret} autoComplete="off" spellCheck={false} />
        </Field>
        <Field label="Secret access key" hint={secretHint} required={needSecret}>
          <PasswordInput name="secretAccessKey" maxLength={256} required={needSecret} autoComplete="off" spellCheck={false} />
        </Field>
      </>
    );
  }
  if (kind === "postmark") {
    return (
      <>
        <Field label="Server API token" hint={secretHint} required={needSecret}>
          <PasswordInput name="serverToken" maxLength={256} required={needSecret} autoComplete="off" spellCheck={false} />
        </Field>
        <Field label="Message stream" hint="The id of a Broadcasts stream, such as broadcast." required>
          <Input name="stream" required maxLength={64} defaultValue={settings?.stream ?? "broadcast"} autoComplete="off" spellCheck={false} />
        </Field>
      </>
    );
  }
  return (
    <>
      <Field label="Host" hint="The mail server's name, such as relay.example.com." required>
        <Input name="host" required maxLength={253} defaultValue={settings?.host ?? ""} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Port" hint="465 for TLS, 587 for STARTTLS." required>
        <NumberInput name="port" required min={1} max={65535} defaultValue={String(settings?.port ?? 587)} />
      </Field>
      <RadioGroup legend="Security" name="security" defaultValue={settings?.security ?? "starttls"}>
        <Radio value="tls" label="TLS" description="The connection is encrypted from the start." />
        <Radio value="starttls" label="STARTTLS" description="It starts plain and is upgraded before anything is sent." />
      </RadioGroup>
      <Field label="User" required>
        <Input name="user" required maxLength={255} defaultValue={settings?.user ?? ""} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Password" hint={secretHint} required={needSecret}>
        <PasswordInput name="password" maxLength={512} required={needSecret} autoComplete="off" />
      </Field>
    </>
  );
}

/** The check runs before the save: nothing is saved until it passes. */
export function AddServiceForm({ action, practiceOffered, guide, onCancel }: { action: Run; practiceOffered: boolean; onCancel: () => void; guide?: (kind: Kind) => ReactNode }) {
  const [kind, setKind] = useState<Kind>("ses");
  const [practice, setPractice] = useState(false);
  return (
    <ActionForm
      action={action}
      footer={
        <FormActions>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Checking…">
            Add and check
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <RadioCards
          legend="Which service"
          name="kind"
          value={kind}
          onValueChange={(v) => setKind(v as Kind)}
          options={(["ses", "postmark", "smtp"] as const).map((k) => ({ value: k, label: KIND_WORDS[k], description: KIND_LINES[k], icon: k === "smtp" ? <Icon name="server" /> : <ServiceMark service={k} /> }))}
        />
        {guide?.(kind)}
        <FormSection stacked title="Its connection">
          <Field label="Name" hint="What your team calls it, such as Amazon SES (Ireland)." required>
            <Input name="name" required maxLength={80} autoComplete="off" />
          </Field>
          <KindFields key={kind} kind={kind} keep={false} practice={practice} />
          {practiceOffered ? (
            <Checkbox name="practice" value="on" checked={practice} onCheckedChange={(v) => setPractice(v === true)} label="Practice service (sends nothing)" description={`It keeps each message in this server's test mailbox, for trying ${HEAD.name} out.`} />
          ) : null}
        </FormSection>
      </div>
    </ActionForm>
  );
}

/** A blank secret keeps the saved one. */
export function ChangeServiceForm({ action, kind, name, settings, practice, onDone }: { action: Run; kind: Kind; name: string; settings: MailServiceSettings; practice: boolean; onDone: () => void }) {
  return (
    <ActionForm
      action={action}
      closeDialogOnSuccess
      onSuccess={(state) => {
        toast(state.notice ?? "Saved", { tone: "success" });
        onDone();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Checking…">
            Check and save
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <Field label="Name" required>
          <Input name="name" required maxLength={80} defaultValue={name} autoComplete="off" />
        </Field>
        <KindFields kind={kind} settings={settings} keep practice={practice} />
      </div>
    </ActionForm>
  );
}
