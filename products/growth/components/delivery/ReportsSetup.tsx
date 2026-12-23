"use client";

import { ServiceName } from "@/components/settings/ServiceName";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Radio, RadioGroup } from "@/packages/brand/react/Choice";
import { buttonClass } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { HEAD } from "@/lib/brand/head";
import { CredentialsOnce } from "./CredentialsOnce";
import type { MailServiceKind, MailServiceReports } from "@/lib/db/schema/delivery";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState<{ secret?: string }>>;

const SOURCES: ReadonlyArray<{ value: string; label: string; description: string }> = [
  { value: "sendgrid", label: "SendGrid", description: "Its relay, with the signed event webhook on." },
  { value: "ses", label: "Amazon SES over SMTP", description: "Its SMTP endpoint, with a configuration set's events through Amazon SNS." },
  { value: "postmark", label: "Postmark over SMTP", description: "Its SMTP server, with the stream's webhooks." },
  { value: "mailbox", label: "The bounce mailbox", description: `Bounces come back to one mailbox, which ${HEAD.name} reads.` },
  { value: "none", label: "None", description: "Nothing comes back: bounces are not read." },
];

/** A person's alone: a wrong trust anchor decides whom Growth believes about bounces and complaints. */
export function ReportsSetup({ action, kind, reports, topicArn, configurationSet, stream, hasCredentials, mailboxSet }: { action: Run; kind: MailServiceKind; reports: MailServiceReports; topicArn: string | null; configurationSet: string | null; stream: string | null; hasCredentials: boolean; mailboxSet: boolean }) {
  const router = useRouter();
  const [source, setSource] = useState<string>(kind === "ses" ? "ses" : kind === "postmark" ? "postmark" : reports === "own" ? "none" : reports);
  const chooser = kind === "smtp" || kind === "suite";
  const [secret, setSecret] = useState<string | null>(null);
  return (
    <>
      {secret ? <CredentialsOnce address={secret} onClose={() => setSecret(null)} /> : null}
      <ActionForm
        action={action}
        onSuccess={(state) => {
          toast(state.notice ?? "Saved", { tone: "success" });
          router.refresh();
        }}
        footer={
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
              {source === "postmark" && !hasCredentials ? "Make the webhook's credentials" : "Save"}
            </SubmitButton>
          </FormActions>
        }
      >
        <div className="growth-stack">
          {chooser ? (
            <RadioGroup legend="Where its reports come from" name="source" value={source} onValueChange={setSource}>
              {SOURCES.filter((s) => s.value !== "mailbox" || mailboxSet || reports === "mailbox").map((s) => (
                <Radio key={s.value} value={s.value} label={<ServiceName service={s.value}>{s.label}</ServiceName>} description={s.description} />
              ))}
            </RadioGroup>
          ) : null}
          {source === "ses" ? (
            <>
              <Field label="The SNS topic's ARN" hint="Only messages from this topic are read; Amazon signs every topic's the same way." required>
                <Input name="topicArn" required maxLength={300} defaultValue={topicArn ?? ""} autoComplete="off" spellCheck={false} placeholder="arn:aws:sns:eu-west-1:123456789012:growth-ses-events" />
              </Field>
              {chooser ? (
                <Field label="Configuration set" hint="Its messages name it in X-SES-CONFIGURATION-SET, which Amazon takes off before sending." required>
                  <Input name="configurationSet" required maxLength={64} defaultValue={configurationSet ?? ""} autoComplete="off" spellCheck={false} />
                </Field>
              ) : null}
            </>
          ) : null}
          {source === "postmark" && chooser ? (
            <Field label="Message stream" hint="The id of the Broadcasts stream its messages go on." required>
              <Input name="stream" required maxLength={64} defaultValue={stream ?? "broadcast"} autoComplete="off" spellCheck={false} />
            </Field>
          ) : null}
          {source === "sendgrid" ? (
            <Field label="Verification key" hint="Mail Settings, Event Webhook, Signed Event Webhook: the key SendGrid shows." required>
              <Textarea name="publicKey" required rows={3} maxLength={4096} autoComplete="off" spellCheck={false} />
            </Field>
          ) : null}
        </div>
      </ActionForm>
    </>
  );
}
