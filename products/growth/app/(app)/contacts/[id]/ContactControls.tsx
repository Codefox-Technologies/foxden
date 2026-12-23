"use client";

import { FromApp } from "@/packages/brand/react/OtherApp";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ActionForm, answerOf, refused } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass, IconButton, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Fieldset, FormActions, FormGrid } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { EditContactState } from "../actions";
import { HEAD } from "@/lib/brand/head";

type Done = { error?: string; changed?: number };

async function settle(run: Promise<Done>, said: string, refresh: () => void): Promise<boolean> {
  const done = await answerOf(run);
  if (done.error) {
    toastError("That did not work", done.error);
    return false;
  }
  toast(said, { tone: "success" });
  refresh();
  return true;
}

export function TopicControl({
  contactId,
  topicId,
  topic,
  subscribed,
  action,
}: {
  contactId: string;
  topicId: string;
  topic: string;
  subscribed: boolean;
  action: (ids: string[], topicId: string, to: "subscribed" | "unsubscribed", basis: "consent" | "customer", note: string) => Promise<Done>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (subscribed) {
    return (
      <Button
        size="sm"
        variant="secondary"
        onClick={async () => {
          const ok = await confirm({ title: `Unsubscribe from ${topic}?`, message: "It is recorded in their consent history, as yours, with the time.", confirmLabel: "Unsubscribe" });
          if (ok) await settle(action([contactId], topicId, "unsubscribed", "consent", ""), `Unsubscribed from ${topic}`, () => router.refresh());
        }}
      >
        Unsubscribe
      </Button>
    );
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const ok = await settle(
        action([contactId], topicId, "subscribed", form.get("basis") === "customer" ? "customer" : "consent", String(form.get("note") ?? "")),
        `Subscribed to ${topic}`,
        () => router.refresh(),
      );
      if (ok) setOpen(false);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Subscribe
      </Button>
      <DialogContent size="sm" closeLabel="Close">
        <form onSubmit={submit} className="growth-stack">
          <DialogTitle>{`Subscribe to ${topic}`}</DialogTitle>
          <DialogDescription>Recorded in their consent history, as yours, with the time and your words.</DialogDescription>
          <RadioCards
            legend="Why may they be mailed?"
            name="basis"
            defaultValue="consent"
            options={[
              { value: "consent", label: "They asked to hear from us" },
              { value: "customer", label: "They are an existing customer", description: "Mailed only on topics that reach customers." },
            ]}
          />
          <Field label="How did they agree?" hint="For example: asked for it by email on 3 March.">
            <Textarea name="note" rows={2} maxLength={500} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              Subscribe
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditContact({
  contact,
  action,
  managed = null,
  languages,
}: {
  contact: { email: string; firstName: string | null; lastName: string | null; company: string | null; language: string | null; tags: string[]; attributes: Record<string, string> };
  action: (prev: EditContactState, form: FormData) => Promise<EditContactState>;
  /**
   * Mirrored from Fennec: its name, address and company are read here and changed there (the sentence says
   * where).
   */
  managed?: { sentence: string; url: string | null } | null;
  languages: { options: Array<{ code: string; label: string }>; defaultLabel: string };
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState(() => Object.entries(contact.attributes).map(([k, v], i) => ({ id: i, key: k, value: v })));
  const [nextId, setNextId] = useState(rows.length);
  const [tags, setTags] = useState(contact.tags.join(", "));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="primary" onClick={() => setOpen(true)}>
        <Icon name="pencil-line" /> Edit
      </Button>
      <DialogContent size="lg" closeLabel="Close">
        <DialogTitle>Edit contact</DialogTitle>
        <DialogDescription className="growth-dialog-desc">Their address, name and company, and the tags and attributes a segment can use. Their topics are changed on the page.</DialogDescription>
        <ActionForm
          action={action}
          closeDialogOnSuccess
          onSuccess={(state) => toast(state.notice ?? "Saved", { tone: "success" })}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                Save
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            {managed ? (
              <Alert tone="info" title="Managed in Customers" live="off">
                {managed.sentence}
                {managed.url ? (
                  <>
                    {" "}
                    <FromApp app="fennec" href={managed.url}>Open in Customers</FromApp>
                  </>
                ) : null}
              </Alert>
            ) : null}
            <Field label="Email address" required>
              <Input name="email" type="email" required defaultValue={contact.email} spellCheck={false} readOnly={Boolean(managed)} />
            </Field>
            <FormGrid>
              <Field label="First name">
                <Input name="firstName" defaultValue={contact.firstName ?? ""} readOnly={Boolean(managed)} />
              </Field>
              <Field label="Last name">
                <Input name="lastName" defaultValue={contact.lastName ?? ""} readOnly={Boolean(managed)} />
              </Field>
            </FormGrid>
            <Field label="Company">
              <Input name="company" defaultValue={contact.company ?? ""} readOnly={Boolean(managed)} />
            </Field>
            <Field label="Language" hint="The language their emails are sent in, where a translation is ready. Only what they told you.">
              <Select name="language" defaultValue={contact.language ?? ""} search={false}>
                <option value="">{languages.defaultLabel}</option>
                {languages.options.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Tags" hint="Separate several with commas.">
              <Input value={tags} onValueChange={setTags} />
            </Field>
            {tags
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean)
              .map((t) => (
                <input key={t} type="hidden" name="tags" value={t} />
              ))}
            {Object.keys(contact.attributes).map((k) => (
              <input key={k} type="hidden" name="attrWas" value={k} />
            ))}
            <Fieldset legend="Attributes" hint="Anything else you keep about them, such as a city or a plan. A segment can use them.">
              <div className="growth-attributes">
              {rows.map((r) => (
                <div key={r.id} className="growth-attribute">
                  <Input name="attrKey" aria-label="Attribute" placeholder="Name" defaultValue={r.key} maxLength={60} />
                  <Input name="attrValue" aria-label={`Value of ${r.key || "the attribute"}`} placeholder="Value" defaultValue={r.value} maxLength={500} />
                  <IconButton aria-label={`Remove ${r.key || "this attribute"}`} variant="ghost" type="button" onClick={() => setRows(rows.filter((x) => x.id !== r.id))}>
                    <Icon name="x" />
                  </IconButton>
                </div>
              ))}
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="dashed"
                  onClick={() => {
                    setRows([...rows, { id: nextId, key: "", value: "" }]);
                    setNextId(nextId + 1);
                  }}
                >
                  <Icon name="plus" /> Add an attribute
                </Button>
              </div>
              </div>
            </Fieldset>
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Each `part` is its own head action, so a phone's head folds them behind More. */
export function ContactActions({
  part,
  contactId,
  email,
  archived,
  suppressed,
  canErase,
  managed = false,
  gone = false,
  archive,
  doNotMail,
  erase,
}: {
  part: "archive" | "doNotMail" | "erase";
  contactId: string;
  email: string;
  archived: boolean;
  suppressed: boolean;
  canErase: boolean;
  /** Mirrored from Fennec: archived and erased there, so neither is offered here. */
  managed?: boolean;
  /** Mirrored, and Fennec no longer has them: what Growth holds about them may be erased here. */
  gone?: boolean;
  archive: (ids: string[], restore: boolean) => Promise<Done>;
  doNotMail: (id: string, note: string) => Promise<Done>;
  erase: (id: string, typed: string) => Promise<{ error?: string; kept?: string | null }>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [erasing, setErasing] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  return (
    <>
      {managed || part !== "archive" ? null : (
      <Button
        variant="secondary"
        onClick={async () => {
          if (!archived && !(await confirm({ title: "Archive this contact?", message: "They leave the list and are never mailed while archived. Restore brings them back.", confirmLabel: "Archive" }))) return;
          await settle(archive([contactId], archived), archived ? "Contact restored" : "Contact archived", () => router.refresh());
        }}
      >
        <Icon name={archived ? "archive-restore" : "archive"} /> {archived ? "Restore" : "Archive"}
      </Button>
      )}
      {suppressed || part !== "doNotMail" ? null : (
        <Button
          variant="secondary"
          onClick={async () => {
            if (!(await confirm({ title: "Never mail this address?", message: `${email} goes on the do-not-mail list. It is never mailed, whatever its subscriptions say, until a person who can manage ${HEAD.place} takes it off.`, confirmLabel: "Do not mail" }))) return;
            await settle(doNotMail(contactId, ""), "On the do-not-mail list", () => router.refresh());
          }}
        >
          <Icon name="ban" /> Do not mail
        </Button>
      )}
      {part === "erase" && canErase && (!managed || gone) ? (
        <Dialog open={erasing} onOpenChange={(o) => (setErasing(o), setTyped(""), setRefusal(null))}>
          <Button variant="danger" onClick={() => setErasing(true)}>
            <Icon name="trash-2" /> Erase
          </Button>
          <DialogContent size="md" role="alertdialog" closeLabel="Close" dismissible={!busy}>
            <form
              className="growth-stack"
              onSubmit={async (event) => {
                event.preventDefault();
                setBusy(true);
                try {
                  const done = await answerOf(erase(contactId, typed));
                  if (done.error) {
                    setRefusal(refused(done));
                    return;
                  }
                  toast(done.kept ? "Erased. The address stays on the do-not-mail list." : "Erased", { tone: "success" });
                  router.push("/contacts");
                } finally {
                  setBusy(false);
                }
              }}
            >
              <DialogTitle>Erase this contact for good?</DialogTitle>
              <DialogDescription>
                Their name, details, tags, subscriptions and consent history are deleted, and cannot be brought back. Use it when someone asks you to
                forget them.
              </DialogDescription>
              <Alert tone="info" title="What stays">
                If they unsubscribed, bounced or marked your mail as spam, their address stays on the do-not-mail list, so a later import cannot make it
                mailable again. The activity log keeps that a contact was erased, and by whom, but nothing about them.
              </Alert>
              <Field label={`Type ${email} to confirm`} error={refusal ?? undefined}>
                <Input value={typed} onValueChange={setTyped} autoComplete="off" spellCheck={false} />
              </Field>
              <DialogFooter>
                <Button type="button" variant="secondary" onClick={() => setErasing(false)} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" variant="danger" loading={busy} disabled={typed.trim().toLowerCase() !== email.trim().toLowerCase()}>
                  Erase for good
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
