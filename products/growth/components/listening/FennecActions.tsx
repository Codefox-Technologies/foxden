"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Combobox } from "@/packages/brand/react/Combobox";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { MenuItem } from "@/packages/brand/react/Popover";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import { makeLeadAction, noteOnContactAction, reasonFromItemAction, searchFennecContactsAction } from "@/app/(app)/inbox/fennec-actions";
import { FENNEC_COPY, OWN_LINE_MAX } from "@/lib/listening/fennec-words";
import { REASON_COPY } from "@/lib/outbound/words";
import { madeInApp } from "@/packages/brand/react/made-in-app";

/** The lead's name as the dialog starts it, or null while Growth runs alone. */
/**
 * `termsBound`: a source whose terms keep words short; Fennec gets the addresses only, and the dialogs
 * say so.
 */
export type FennecItem = { leadName: string; termsBound?: boolean } | null;

/** The dialogs are drawn outside the menu, which closes as one opens. */
export function useFennecActions(itemId: string, fennec: FennecItem): { items: ReactNode; dialogs: ReactNode; openLead: (() => void) | null } {
  const router = useRouter();
  const [open, setOpen] = useState<"lead" | "note" | "reason" | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [contact, setContact] = useState("");

  if (!fennec) {
    return {
      items: (
        <MenuItem asChild>
          <NextLink href={FENNEC_COPY.aloneHref}>
            <Icon name="link" size={16} /> {FENNEC_COPY.alone}
          </NextLink>
        </MenuItem>
      ),
      dialogs: null,
      openLead: null,
    };
  }

  const show = (which: "lead" | "note" | "reason") => {
    setRefusal(null);
    setContact("");
    setOpen(which);
  };
  const submit = async (event: FormEvent<HTMLFormElement>, call: (form: FormData) => Promise<{ error?: string; notice?: string; url?: string }>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const done = await answerOf(call(new FormData(event.currentTarget)));
      if (done.error) return setRefusal(refused(done));
      if (done.url) madeInApp({ app: "fennec", says: done.notice ?? FENNEC_COPY.leadMade, href: done.url });
      else toast(done.notice ?? FENNEC_COPY.leadMade, { tone: "success" });
      setOpen(null);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };
  const field = (form: FormData, key: string) => String(form.get(key) ?? "");

  return {
    items: (
      <>
        <MenuItem onSelect={() => show("lead")}>
          <Icon name="user-plus" size={16} /> {FENNEC_COPY.makeLead}
        </MenuItem>
        <MenuItem onSelect={() => show("note")}>
          <Icon name="notebook-pen" size={16} /> {FENNEC_COPY.addNote}
        </MenuItem>
        <MenuItem onSelect={() => show("reason")}>
          <Icon name="send" size={16} /> {REASON_COPY.fromItem}
        </MenuItem>
      </>
    ),
    dialogs: (
      <>
        <Dialog open={open === "lead"} onOpenChange={(next) => (next ? show("lead") : setOpen(null))}>
          <DialogContent size="sm" closeLabel={FENNEC_COPY.cancel} dismissible={!busy}>
            <form className="growth-stack" onSubmit={(event) => void submit(event, (form) => makeLeadAction(itemId, { name: field(form, "name"), company: field(form, "company"), email: field(form, "email") }))}>
              <DialogTitle>{FENNEC_COPY.leadTitle}</DialogTitle>
              <DialogDescription>{fennec.termsBound ? FENNEC_COPY.leadTermsSentence : FENNEC_COPY.leadSentence}</DialogDescription>
              {refusal ? <Alert tone="danger">{refusal}</Alert> : null}
              <Field label={FENNEC_COPY.name} required>
                <Input name="name" defaultValue={fennec.leadName} maxLength={200} autoComplete="off" required />
              </Field>
              <Field label={FENNEC_COPY.company}>
                <Input name="company" maxLength={300} autoComplete="off" />
              </Field>
              <Field label={FENNEC_COPY.email} hint={FENNEC_COPY.emailHint}>
                <Input name="email" type="email" maxLength={254} autoComplete="off" />
              </Field>
              <DialogFooter>
                <Button type="button" onClick={() => setOpen(null)} disabled={busy}>
                  {FENNEC_COPY.cancel}
                </Button>
                <Button type="submit" variant="primary" loading={busy}>
                  {FENNEC_COPY.makeTheLead}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        <Dialog open={open === "note"} onOpenChange={(next) => (next ? show("note") : setOpen(null))}>
          <DialogContent size="sm" closeLabel={FENNEC_COPY.cancel} dismissible={!busy}>
            <form className="growth-stack" onSubmit={(event) => void submit(event, (form) => noteOnContactAction(itemId, contact, field(form, "note")))}>
              <DialogTitle>{FENNEC_COPY.noteTitle}</DialogTitle>
              <DialogDescription>{fennec.termsBound ? `${FENNEC_COPY.noteSentence} ${FENNEC_COPY.noteTermsLine}` : FENNEC_COPY.noteSentence}</DialogDescription>
              {refusal ? <Alert tone="danger">{refusal}</Alert> : null}
              <Field label={FENNEC_COPY.contact} required>
                <Combobox
                  value={contact}
                  onValueChange={setContact}
                  loadOptions={(q) => searchFennecContactsAction(q)}
                  placeholder={FENNEC_COPY.contactPlaceholder}
                  emptyText={FENNEC_COPY.noContacts}
                  required
                />
              </Field>
              <Field label={FENNEC_COPY.ownLine} hint={FENNEC_COPY.ownLineHint}>
                <Textarea name="note" rows={2} autoGrow maxRows={5} maxLength={OWN_LINE_MAX} />
              </Field>
              <DialogFooter>
                <Button type="button" onClick={() => setOpen(null)} disabled={busy}>
                  {FENNEC_COPY.cancel}
                </Button>
                <Button type="submit" variant="primary" loading={busy} disabled={!contact}>
                  {FENNEC_COPY.addTheNote}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        <Dialog open={open === "reason"} onOpenChange={(next) => (next ? show("reason") : setOpen(null))}>
          <DialogContent size="sm" closeLabel={FENNEC_COPY.cancel} dismissible={!busy}>
            <form className="growth-stack" onSubmit={(event) => void submit(event, (form) => reasonFromItemAction(itemId, contact, field(form, "words")))}>
              <DialogTitle>{REASON_COPY.fromItemTitle}</DialogTitle>
              <DialogDescription>{REASON_COPY.fromItemSentence}</DialogDescription>
              {refusal ? <Alert tone="danger">{refusal}</Alert> : null}
              <Field label={REASON_COPY.fromItemPerson} required>
                <Combobox
                  value={contact}
                  onValueChange={setContact}
                  loadOptions={(q) => searchFennecContactsAction(q)}
                  placeholder={FENNEC_COPY.contactPlaceholder}
                  emptyText={FENNEC_COPY.noContacts}
                  required
                />
              </Field>
              <Field label={REASON_COPY.fromItemWords} hint={REASON_COPY.length}>
                <Input name="words" maxLength={140} autoComplete="off" required />
              </Field>
              <DialogFooter>
                <Button type="button" onClick={() => setOpen(null)} disabled={busy}>
                  {FENNEC_COPY.cancel}
                </Button>
                <Button type="submit" variant="primary" loading={busy} disabled={!contact}>
                  {REASON_COPY.fromItemSave}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </>
    ),
    openLead: () => show("lead"),
  };
}
