"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { MenuItem } from "@/packages/brand/react/Popover";
import { handToSupportAction } from "@/app/(app)/inbox/support-actions";
import { OWN_LINE_MAX } from "@/lib/listening/fennec-words";
import { SUPPORT_COPY } from "@/lib/listening/support-words";
import { madeInApp } from "@/packages/brand/react/made-in-app";

/** The person's name to start from. Null while Culpeo is not linked, and once the item is with support. */
export type SupportItem = { name: string; termsBound?: boolean } | null;

/**
 * The dialog is drawn outside the menu, which closes as it opens. The reply to the person is written in
 * Culpeo.
 */
export function useSupportActions(itemId: string, support: SupportItem): { items: ReactNode; dialogs: ReactNode } {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  if (!support) return { items: null, dialogs: null };

  const show = () => {
    setRefusal(null);
    setOpen(true);
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? "");
    setBusy(true);
    try {
      const done = await answerOf(handToSupportAction(itemId, { name: field("name"), email: field("email"), note: field("note") }));
      if (done.error) return setRefusal(refused(done));
      madeInApp({ app: "communications", says: done.notice ?? SUPPORT_COPY.handedAgain, name: field("name"), href: done.url });
      setOpen(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  return {
    items: (
      <MenuItem onSelect={show}>
        <Icon name="life-buoy" size={16} /> {SUPPORT_COPY.hand}
      </MenuItem>
    ),
    dialogs: (
      <Dialog open={open} onOpenChange={(next) => (next ? show() : setOpen(false))}>
        <DialogContent size="sm" closeLabel={SUPPORT_COPY.cancel} dismissible={!busy}>
          <form className="growth-stack" onSubmit={(event) => void submit(event)}>
            <DialogTitle>{SUPPORT_COPY.title}</DialogTitle>
            <DialogDescription>{support.termsBound ? SUPPORT_COPY.termsSentence : SUPPORT_COPY.sentence}</DialogDescription>
            {refusal ? <Alert tone="danger">{refusal}</Alert> : null}
            <Field label={SUPPORT_COPY.name} required>
              <Input name="name" defaultValue={support.name} maxLength={200} autoComplete="off" required />
            </Field>
            <Field label={SUPPORT_COPY.email} hint={SUPPORT_COPY.emailHint}>
              <Input name="email" type="email" maxLength={254} autoComplete="off" />
            </Field>
            <Field label={SUPPORT_COPY.ownLine} hint={SUPPORT_COPY.ownLineHint}>
              <Textarea name="note" rows={2} autoGrow maxRows={5} maxLength={OWN_LINE_MAX} />
            </Field>
            <DialogFooter>
              <Button type="button" onClick={() => setOpen(false)} disabled={busy}>
                {SUPPORT_COPY.cancel}
              </Button>
              <Button type="submit" variant="primary" loading={busy}>
                {SUPPORT_COPY.handIt}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    ),
  };
}
