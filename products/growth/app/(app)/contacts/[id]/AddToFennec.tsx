"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormGrid } from "@/packages/brand/react/FormLayout";
import { AppAction } from "@/packages/brand/react/OtherApp";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { ADD_PERSON_COPY, ADD_PERSON_NOTE_MAX } from "@/lib/fennec/words";
import { madeInApp } from "@/packages/brand/react/made-in-app";

type Typed = { firstName: string; lastName: string; company: string; note: string };

export function AddToFennec({
  contact,
  action,
}: {
  contact: { firstName: string | null; lastName: string | null; company: string | null };
  action: (input: Typed) => Promise<{ error?: string; notice?: string; url?: string }>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const typed = (name: keyof Typed) => String(form.get(name) ?? "");
    setBusy(true);
    try {
      const done = await answerOf(action({ firstName: typed("firstName"), lastName: typed("lastName"), company: typed("company"), note: typed("note") }));
      if (done.error) return setRefusal(refused(done));
      madeInApp({ app: "fennec", says: done.notice ?? ADD_PERSON_COPY.added, name: [typed("firstName"), typed("lastName")].filter(Boolean).join(" "), href: done.url });
      setOpen(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setRefusal(null);
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <AppAction app="fennec">{ADD_PERSON_COPY.button}</AppAction>
      </DialogTrigger>
      <DialogContent size="sm" closeLabel="Close" dismissible={!busy}>
        <form className="growth-stack" onSubmit={(event) => void submit(event)}>
          <DialogTitle>{ADD_PERSON_COPY.title}</DialogTitle>
          <DialogDescription>{ADD_PERSON_COPY.sentence}</DialogDescription>
          {refusal ? <Alert tone="danger">{refusal}</Alert> : null}
          <FormGrid>
            <Field label="First name" required>
              <Input name="firstName" defaultValue={contact.firstName ?? ""} maxLength={200} autoComplete="off" required />
            </Field>
            <Field label="Last name">
              <Input name="lastName" defaultValue={contact.lastName ?? ""} maxLength={200} autoComplete="off" />
            </Field>
          </FormGrid>
          <Field label="Company">
            <Input name="company" defaultValue={contact.company ?? ""} maxLength={300} autoComplete="off" />
          </Field>
          <Field label={ADD_PERSON_COPY.note}>
            <Input name="note" maxLength={ADD_PERSON_NOTE_MAX} autoComplete="off" />
          </Field>
          <DialogFooter>
            <Button type="button" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              {ADD_PERSON_COPY.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
