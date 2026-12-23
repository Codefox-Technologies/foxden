"use client";

import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { instantiateAction } from "@/app/(dashboard)/documents/actions";
import { attempt } from "@/lib/attempt";
import { Button } from "@/packages/brand/react/controls";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@/packages/brand/react/Dialog";
import { Field, Fieldset } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";
import styles from "./dashboard.module.css";
import own from "./template.module.css";

interface TemplateRole {
  roleName: string;
  duty: string;
}


function UseTemplateForm({
  templateId,
  defaultTitle,
  roles,
  onBusyChange,
}: {
  templateId: string;
  defaultTitle: string;
  roles: TemplateRole[];
  /** Told when a create starts and fails, so a dialog can hold itself open meanwhile. */
  onBusyChange?: (busy: boolean) => void;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusyState] = useState(false);
  const setBusy = (b: boolean) => {
    setBusyState(b);
    onBusyChange?.(b);
  };
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<Record<string, string>>({});

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const bindings = roles.map((r) => ({
      roleName: r.roleName,
      name: String(fd.get(`name:${r.roleName}`) ?? "").trim(),
      email: String(fd.get(`email:${r.roleName}`) ?? "").trim(),
    }));
    const found: Record<string, string> = {};
    for (const b of bindings) {
      if (!b.name) found[`name:${b.roleName}`] = `Enter the name of who will be ${b.roleName}.`;
      if (!b.email) found[`email:${b.roleName}`] = `Enter ${b.roleName}'s email address.`;
      else if (!isEmailAddress(b.email)) found[`email:${b.roleName}`] = "Enter an email address like name@example.com.";
    }
    setInvalid(found);
    setError(null);
    const first = Object.keys(found)[0];
    if (first) {
      form.current?.querySelector<HTMLInputElement>(`[name="${CSS.escape(first)}"]`)?.focus();
      return;
    }
    const title = String(fd.get("title") ?? "").trim() || defaultTitle;
    setBusy(true);
    const res = await attempt("Could not create the draft", () => instantiateAction(templateId, { title, bindings }));
    if (res.error || !res.id) {
      setBusy(false);
      setError(res.error ?? "The draft could not be created. Try again.");
      return;
    }
    toast(`Draft created: ${title}`, {
      tone: "success",
      description: "Check the fields, then send it from the builder.",
    });
    router.push(`/documents/${res.id}/builder`);
  }

  const clear = (name: string) =>
    invalid[name] && setInvalid(({ [name]: _gone, ...rest }) => rest);

  return (
    <form ref={form} onSubmit={(e) => void submit(e)} className={`${styles.formStack} ${own.useForm}`} noValidate>
      {error && (
        <Alert tone="danger" size="sm" live="assertive">
          {error}
        </Alert>
      )}
      <Field label="Document name" hint="What the draft, and its emails, will be called.">
        <Input name="title" type="text" defaultValue={defaultTitle} />
      </Field>
      {/* Each field's accessible name opens with the visible words (WCAG 2.5.3) and says which role it is. */}
      {roles.map((r) => (
        <Fieldset key={r.roleName} legend={r.roleName} hint={r.duty}>
          <div className={styles.pairRow}>
            <Field label="Full name" required error={invalid[`name:${r.roleName}`]}>
              <Input
                name={`name:${r.roleName}`}
                type="text"
                autoComplete="off"
                aria-label={`Full name, ${r.roleName}`}
                onChange={() => clear(`name:${r.roleName}`)}
              />
            </Field>
            <Field label="Email" required error={invalid[`email:${r.roleName}`]}>
              <Input
                name={`email:${r.roleName}`}
                type="email"
                autoComplete="off"
                aria-label={`Email, ${r.roleName}`}
                onChange={() => clear(`email:${r.roleName}`)}
              />
            </Field>
          </div>
        </Fieldset>
      ))}
      <DialogFooter>
        <DialogClose className="fx-btn" disabled={busy}>
          Cancel
        </DialogClose>
        <Button type="submit" variant="primary" loading={busy}>
          Create draft
        </Button>
      </DialogFooter>
    </form>
  );
}

export function UseTemplateDialog(props: { templateId: string; defaultTitle: string; roles: TemplateRole[] }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog>
      <DialogTrigger className="fx-btn fx-btn-primary">Use this template</DialogTrigger>
      <DialogContent size="md" closeLabel="Close" dismissible={!busy}>
        <DialogTitle>Use this template</DialogTitle>
        <DialogDescription>
          Say who fills each role. The draft opens in the builder with the same pages and fields, ready to check and
          send.
        </DialogDescription>
        <UseTemplateForm
          {...props}
          onBusyChange={setBusy}
        />
      </DialogContent>
    </Dialog>
  );
}
