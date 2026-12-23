"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Checkbox, Radio, RadioGroup } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, NumberInput, PasswordInput } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import type { MailboxAfterRead, MailboxSecurity } from "@/lib/db/schema/delivery";
import { HEAD } from "@/lib/brand/head";

type FormRun = (prev: ActionState, form: FormData) => Promise<ActionState>;
type Run = () => Promise<ActionState>;

/** Never its password. */
export interface MailboxFields {
  address: string;
  host: string;
  port: number;
  security: MailboxSecurity;
  username: string;
  folder: string;
  afterRead: MailboxAfterRead;
  moveTo: string;
  practice: boolean;
}

/** A change keeps the saved password when the field is left blank. */
function MailboxForm({ action, given, defaultMoveTo, practiceOffered, onDone }: { action: FormRun; given: MailboxFields | null; defaultMoveTo: string; practiceOffered: boolean; onDone: () => void }) {
  const [security, setSecurity] = useState<MailboxSecurity>(given?.security ?? "tls");
  const [afterRead, setAfterRead] = useState<MailboxAfterRead>(given?.afterRead ?? "move");
  const [practice, setPractice] = useState(given?.practice ?? false);
  const keep = Boolean(given);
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
          <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Signing in…">
            {keep ? "Check and save" : "Sign in and save"}
          </SubmitButton>
        </FormActions>
      }
    >
      <div className="growth-stack">
        <Field label="Bounce address" hint="The return path of every message a mail server sends with its reports here." required>
          <Input name="address" type="email" required maxLength={320} defaultValue={given?.address ?? ""} autoComplete="off" spellCheck={false} placeholder="bounces@your-domain.com" />
        </Field>
        <Field label="IMAP server" required>
          <Input name="host" required maxLength={255} defaultValue={given?.host ?? ""} autoComplete="off" spellCheck={false} placeholder="imap.your-domain.com" />
        </Field>
        <RadioGroup legend="Security" name="security" value={security} onValueChange={(v) => setSecurity(v as MailboxSecurity)}>
          <Radio value="tls" label="TLS" description="Encrypted from the start, usually on port 993." />
          <Radio value="starttls" label="STARTTLS" description="Upgraded before the password is sent, usually on port 143." />
        </RadioGroup>
        <Field label="Port" required>
          <NumberInput key={security} name="port" required min={1} max={65535} defaultValue={String(given && given.security === security ? given.port : security === "tls" ? 993 : 143)} />
        </Field>
        <Field label="User" required>
          <Input name="username" required maxLength={320} defaultValue={given?.username ?? ""} autoComplete="off" spellCheck={false} />
        </Field>
        <Field label="Password" hint={keep ? "Leave blank to keep the one saved." : "An app password for Google Workspace. Pasted here once: it is never shown again."} required={!keep && !practice}>
          <PasswordInput name="password" maxLength={512} required={!keep && !practice} autoComplete="off" />
        </Field>
        <Field label="Folder to read" required>
          <Input name="folder" required maxLength={200} defaultValue={given?.folder ?? "INBOX"} autoComplete="off" spellCheck={false} />
        </Field>
        <RadioGroup legend="Once a report is read" name="afterRead" value={afterRead} onValueChange={(v) => setAfterRead(v as MailboxAfterRead)}>
          <Radio value="move" label="Move it to a folder" description={`Made if it is missing. Anything that is not a report stays where it is.`} />
          <Radio value="seen" label="Mark it as read" />
          <Radio value="delete" label="Delete it" />
        </RadioGroup>
        {afterRead === "move" ? (
          <Field label="Move reports to" required>
            <Input name="moveTo" required maxLength={200} defaultValue={given?.moveTo ?? defaultMoveTo} autoComplete="off" spellCheck={false} />
          </Field>
        ) : null}
        {practiceOffered || given?.practice ? (
          <Checkbox name="practice" value="on" checked={practice} onCheckedChange={(v) => setPractice(v === true)} label="Practice mailbox (reads this server's test mailbox)" description={`For trying ${HEAD.name} out: the practice relay's bounces come back here.`} />
        ) : null}
      </div>
    </ActionForm>
  );
}

/** Growth signs in and opens the folder before it saves. */
export function MailboxDialog({ action, given, defaultMoveTo, practiceOffered, primary, small }: { action: FormRun; given: MailboxFields | null; defaultMoveTo: string; practiceOffered: boolean; primary?: boolean; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  return (
    <>
      <Button variant={primary ? "primary" : "secondary"} {...(small ? { size: "sm" as const } : {})} onClick={() => setOpen(true)}>
        <Icon name={given ? "pencil-line" : "plus"} /> {given ? "Change" : "Set up a bounce mailbox"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>{given ? "Change the bounce mailbox" : "Set up a bounce mailbox"}</DialogTitle>
          <DialogDescription className="growth-dialog-desc">{HEAD.name} signs in and opens the folder before it saves anything. It reads that one folder only, and never answers or forwards.</DialogDescription>
          <MailboxForm action={action} given={given} defaultMoveTo={defaultMoveTo} practiceOffered={practiceOffered} onDone={() => router.refresh()} />
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RemoveMailbox({ run }: { run: Run }) {
  const confirm = useConfirm();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="danger"
      loading={busy}
      loadingLabel="Removing…"
      onClick={async () => {
        if (!(await confirm({ title: "Remove the bounce mailbox?", message: "Its password is deleted and it is read no more. What came back from it is kept; services whose reports came to it report nothing until you choose again.", confirmLabel: "Remove" }))) return;
        setBusy(true);
        const done = await answerOf(run());
        setBusy(false);
        if (done.error) toast("Remove", { tone: "danger", description: done.error });
        else {
          toast(done.notice ?? "Removed", { tone: "success" });
          router.refresh();
        }
      }}
    >
      <Icon name="trash-2" /> Remove
    </Button>
  );
}
