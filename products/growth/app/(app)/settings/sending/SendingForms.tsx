"use client";

import { useState } from "react";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { FormDialog } from "@/components/settings/FormDialog";
import { toast } from "@/packages/brand/react/Toaster";
import type { SendingState } from "./actions";
import { HEAD } from "@/lib/brand/head";
import { CAP_LIMITS } from "@/lib/campaigns/cap-limits";
import { RAMP_SWITCH_WORDS } from "@/lib/delivery/arrival-words";
import { COUNT_OPENS_COPY } from "@/lib/tracking/words";

type FormAction = (prev: SendingState, form: FormData) => Promise<SendingState>;

/** The DKIM selector is what a mail server of your own signs with. */
export function AddDomain({ action, askSelector, primary }: { action: FormAction; askSelector: boolean; primary: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        <Icon name="plus" /> Add a domain
      </Button>
      <FormDialog
        title="Add a sending domain"
        description={`The domain your marketing mail comes from. ${HEAD.name} checks its records as soon as you add it.`}
        submit="Add and check"
        action={action}
        open={open}
        onOpenChange={setOpen}
      >
        <Field label="Domain" hint="A subdomain of your company's, such as news.example.com." required>
          <Input name="domain" required maxLength={253} placeholder="news.example.com" autoComplete="off" spellCheck={false} />
        </Field>
        {askSelector && (
          <Field label="DKIM selector" hint="The name your mail server signs with, such as s1. Its setup page says it.">
            <Input name="dkimSelector" maxLength={63} autoComplete="off" spellCheck={false} />
          </Field>
        )}
      </FormDialog>
    </>
  );
}

export function DomainActions({
  domain,
  check,
  remove,
  canManage,
  askSelector,
  selector,
  slowStart,
}: {
  domain: string;
  check: FormAction;
  remove: () => Promise<{ error?: string }>;
  canManage: boolean;
  askSelector: boolean;
  selector: string | null;
  slowStart: { on: boolean; set: (on: boolean) => Promise<{ error?: string }> };
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="growth-actions">
      <ActionForm action={check} onSuccess={(state) => toast(state.notice ?? "Checked", { tone: "success" })} onError={(state) => toast(state.error ?? "Not checked", { tone: "danger" })} renderMessage={() => null}>
        <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Checking…">
          <Icon name="refresh-cw" /> Check again
        </SubmitButton>
      </ActionForm>
      {canManage && (
        <RowActions
          label={`Actions for ${domain}`}
          actions={[
            { label: "DKIM selector", icon: <Icon name="pencil-line" />, hidden: !askSelector, run: () => setOpen(true) },
            {
              label: slowStart.on ? "Turn slow start off" : "Turn slow start on",
              icon: <Icon name="gauge" />,
              confirm: { title: RAMP_SWITCH_WORDS.title(domain), message: `${RAMP_SWITCH_WORDS.description} ${RAMP_SWITCH_WORDS.dialog}`, confirmLabel: slowStart.on ? "Turn it off" : "Turn it on" },
              run: () => slowStart.set(!slowStart.on),
              done: slowStart.on ? RAMP_SWITCH_WORDS.off(domain) : RAMP_SWITCH_WORDS.on(domain),
            },
            {
              label: "Remove",
              icon: <Icon name="trash-2" />,
              tone: "danger",
              confirm: {
                title: `Remove ${domain}?`,
                message: "Nothing can be sent from it any more. Archive its senders first.",
                confirmLabel: "Remove",
              },
              run: remove,
              done: `${domain} removed`,
            },
          ]}
        />
      )}
      {askSelector && (
        <FormDialog
          title={`DKIM selector for ${domain}`}
          description={`The name your mail server signs with. ${HEAD.name} looks the key up under it and checks the domain again.`}
          submit="Save and check"
          action={check}
          open={open}
          onOpenChange={setOpen}
        >
          <Field label="DKIM selector" hint="Leave it empty to clear it.">
            <Input name="dkimSelector" maxLength={63} defaultValue={selector ?? ""} autoComplete="off" spellCheck={false} />
          </Field>
        </FormDialog>
      )}
    </div>
  );
}

export interface SenderFields {
  name: string;
  email: string;
  replyTo: string | null;
}

function SenderFieldset({ sender, domains, withDefault }: { sender?: SenderFields; domains: string[]; withDefault?: boolean }) {
  return (
    <>
      <Field label="Name" hint="What people see beside the address: your company's, or a person's." required>
        <Input name="name" required maxLength={80} defaultValue={sender?.name ?? ""} />
      </Field>
      <Field label="From address" hint={`On one of your sending domains: ${domains.join(", ")}.`} required>
        <Input name="email" type="email" required defaultValue={sender?.email ?? ""} placeholder={domains[0] ? `hello@${domains[0]}` : undefined} autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Replies go to" hint="Leave it empty for replies to come to the From address.">
        <Input name="replyTo" type="email" defaultValue={sender?.replyTo ?? ""} autoComplete="off" spellCheck={false} />
      </Field>
      {withDefault && <Checkbox name="makeDefault" value="true" label="Make it the default" description="New emails start from the default sender." />}
    </>
  );
}

export function AddSender({ action, domains, primary }: { action: FormAction; domains: string[]; primary: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)} disabled={domains.length === 0} title={domains.length === 0 ? "Add a sending domain first" : undefined}>
        <Icon name="plus" /> Add a sender
      </Button>
      <FormDialog title="Add a sender" description="Who your mail comes from. The first sender is the default." submit="Add the sender" action={action} open={open} onOpenChange={setOpen}>
        <SenderFieldset domains={domains} withDefault />
      </FormDialog>
    </>
  );
}

export function SenderRowActions({
  sender,
  test,
  testOff,
  testTo,
  domains,
  canManage,
  isDefault,
  reaches,
  edit,
  makeDefault,
  archive,
}: {
  sender: SenderFields;
  /** One plain message from this sender, to the person pressing it and to nobody else. */
  test: () => Promise<{ error?: string }>;
  /** Why no test can go now, or null. */
  testOff: string | null;
  testTo: string;
  domains: string[];
  canManage: boolean;
  isDefault: boolean;
  /** What a change reaches, as a sentence's subject ("The journey "Welcome""), or null. */
  reaches: string | null;
  edit: FormAction;
  makeDefault: () => Promise<{ error?: string }>;
  archive: () => Promise<{ error?: string }>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <RowActions
        label={`Actions for ${sender.name}`}
        actions={[
          { label: "Send me a test", icon: <Icon name="mail" />, disabled: testOff !== null, run: test, done: `A test is on its way to ${testTo}` },
          { label: "Edit", icon: <Icon name="pencil-line" />, hidden: !canManage, run: () => setOpen(true) },
          { label: "Make default", icon: <Icon name="star" />, hidden: !canManage || isDefault, run: makeDefault, done: `${sender.name} is the default` },
          {
            label: "Archive",
            icon: <Icon name="archive" />,
            tone: "danger",
            hidden: !canManage,
            confirm: { title: `Archive ${sender.name}?`, message: "Nothing more is sent from it. What it sent keeps its name.", confirmLabel: "Archive" },
            run: archive,
            done: `${sender.name} archived`,
          },
        ]}
      />
      {canManage && (
        <FormDialog
          title={`Edit ${sender.name}`}
          description={
            reaches
              ? `Who this sender's mail comes from, and where replies go. ${reaches} will send from it as you change it here, though a person let it go as it is now.`
              : "Who this sender's mail comes from, and where replies go."
          }
          submit="Save"
          action={edit}
          open={open}
          onOpenChange={setOpen}
        >
          <SenderFieldset sender={sender} domains={domains} />
        </FormDialog>
      )}
    </>
  );
}

export function CampaignPace({ action, rate, bounce, complaint, max, softInRow }: { action: FormAction; rate: number; bounce: number; complaint: number; max: number; softInRow?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Change the pace
      </Button>
      <FormDialog
        title="How emails send"
        description="How fast emails hand mail to the mail service, and when a send pauses itself after its first 500 messages."
        submit="Save"
        action={action}
        open={open}
        onOpenChange={setOpen}
      >
        <Field label="Messages a second" required hint="Resend allows 10 a second unless your account has more. Keep a little under it.">
          <NumberInput name="rate" required min={1} max={max} step={1} defaultValue={String(rate)} />
        </Field>
        <Field label="Pause past this share of hard bounces (%)" required>
          <NumberInput name="bounce" required min={0.1} max={50} step={0.1} defaultValue={String(bounce)} />
        </Field>
        <Field label="Pause past this share of spam complaints (%)" required>
          <NumberInput name="complaint" required min={0.01} max={10} step={0.01} defaultValue={String(complaint)} />
        </Field>
        {softInRow !== undefined ? (
          <Field label="Soft bounces in a row before the do-not-mail list" hint="A delivery between starts the count again; 0 never lists an address for soft bounces." required>
            <NumberInput name="softInRow" required min={0} max={20} step={1} defaultValue={String(softInRow)} />
          </Field>
        ) : null}
      </FormDialog>
    </>
  );
}

export function DailyLimit({ action, limit, max, confirmations, confirmationsMax }: { action: FormAction; limit: number; max: number; confirmations: number; confirmationsMax: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Change the limit
      </Button>
      <FormDialog
        title="Daily sending limit"
        description="How many messages may go out each day, counted from midnight UTC. What a day's limit does not let go waits for the next day."
        submit="Save"
        action={action}
        open={open}
        onOpenChange={setOpen}
      >
        <Field label="Messages a day" hint="Emails and test sends." required>
          <NumberInput name="limit" required min={1} max={max} step={1} defaultValue={String(limit)} />
        </Field>
        <Field label="Sign-up confirmations a day" hint="Their own allowance, so a flood of sign-ups never holds an email." required>
          <NumberInput name="confirmations" required min={1} max={confirmationsMax} step={1} defaultValue={String(confirmations)} />
        </Field>
      </FormDialog>
    </>
  );
}

export function FrequencyCapSetting({ action, emails, days }: { action: FormAction; emails: number | null; days: number | null }) {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState(emails !== null);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Change how often
      </Button>
      <FormDialog
        title="How often one person hears from you"
        description="An email is not sent to someone at the limit; a journey email waits until they are under it. Test sends and sign-up confirmations never count."
        submit="Save"
        action={action}
        open={open}
        onOpenChange={setOpen}
      >
        <input type="hidden" name="on" value="off" />
        <Switch name="on" value="on" checked={on} onCheckedChange={setOn} label="Limit how many marketing emails one person gets" />
        {on ? (
          <div className="growth-inline">
            <Field label="No more than (emails)" required>
              <NumberInput name="emails" required min={CAP_LIMITS.emails.min} max={CAP_LIMITS.emails.max} step={1} defaultValue={String(emails ?? 3)} />
            </Field>
            <Field label="In" required>
              <Select name="days" defaultValue={String(days ?? 7)} search={false}>
                {CAP_LIMITS.days.map((d) => (
                  <option key={d} value={String(d)}>
                    {d === 1 ? "1 day" : `${d} days`}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}
      </FormDialog>
    </>
  );
}

export function TrackingSetting({ action, on, countOpens }: { action: FormAction; on: boolean; countOpens: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Change tracking
      </Button>
      <FormDialog
        title="Opens and clicks"
        description="Whether new emails count opens and clicks. How long each is kept is set on Privacy. An email already sent keeps what it was sent with."
        submit="Save"
        action={action}
        open={open}
        onOpenChange={setOpen}
      >
        <input type="hidden" name="on" value="off" />
        <Switch name="on" value="on" defaultChecked={on} label="Track opens and clicks" description="Links go through this server, which counts a click and sends the reader on; a one-pixel image counts an open." />
        <input type="hidden" name="countOpens" value="off" />
        <Switch name="countOpens" value="on" defaultChecked={countOpens} label={COUNT_OPENS_COPY.label} description="Off: tracked emails carry no open image, and their clicks are still counted." />
      </FormDialog>
    </>
  );
}
