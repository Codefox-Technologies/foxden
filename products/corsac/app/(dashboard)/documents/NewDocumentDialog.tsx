"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import styles from "@/components/dashboard/dashboard.module.css";
import { guard } from "@/lib/attempt";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { createDocumentAction, type UploadState } from "./actions";
import { listHref, type Kind } from "./list-href";

/** lib/documents/service.ts' MAX_UPLOAD_BYTES; the server says the same if this is bypassed. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const upload = guard("Could not upload the document", createDocumentAction, (s) => Boolean(s.field));

export default function NewDocumentDialog({ kind }: { kind: Kind }) {
  const router = useRouter();
  const asked = useSearchParams().get("new") === "1";
  const [open, setOpen] = useState(asked);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (asked) setOpen(true);
  }, [asked]);
  function close() {
    setOpen(false);
    if (asked) router.replace(listHref(kind), { scroll: false });
  }
  const template = kind === "template";
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        {template ? "New template" : "Upload document"}
      </Button>
      {open && (
        <Dialog open onClose={close}>
          <DialogContent size="md" closeLabel="Close" dismissible={!busy}>
            <DialogTitle>{template ? "New template" : "Upload document"}</DialogTitle>
            <DialogDescription>
              {template
                ? "Next you name the roles and place their fields. Every draft made from it starts with them."
                : "Next you place the fields and choose who signs."}
            </DialogDescription>
            <NewDocumentForm kind={kind} onBusyChange={setBusy} onCancel={close} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function NewDocumentForm({ kind, onBusyChange, onCancel }: { kind: Kind; onBusyChange(busy: boolean): void; onCancel(): void }) {
  const [state, formAction, pending] = useActionState<UploadState, FormData>(upload, {});
  const [title, setTitle] = useState("");
  const [titleEdited, setTitleEdited] = useState(false);
  // The server's refusal of a file stands until another file is chosen.
  const [fileErrorSeen, setFileErrorSeen] = useState<UploadState | null>(null);
  useEffect(() => onBusyChange(pending), [pending, onBusyChange]);

  return (
    <form action={formAction} className={styles.formStack}>
      <input type="hidden" name="kind" value={kind} />
      {state.error && !state.field && (
        <Alert tone="danger" size="sm" live="assertive">
          {state.error}
        </Alert>
      )}
      <FileDrop
        label="Drop your PDF here"
        chooseLabel="Choose a PDF"
        name="pdf"
        accept="application/pdf,.pdf"
        maxSize={MAX_UPLOAD_BYTES}
        required
        uploading={pending}
        error={state.field === "pdf" && fileErrorSeen !== state ? state.error : undefined}
        onFiles={([file]) => {
          setFileErrorSeen(state);
          // "Contract v3 (signed).pdf" names it "Contract v3 (signed)" until somebody types a name.
          if (file && !titleEdited) setTitle(file.name.replace(/\.pdf$/i, "").trim() || file.name);
        }}
      />
      <Field
        label={kind === "template" ? "Template name" : "Document name"}
        hint={kind === "template" ? "Each draft made from it starts with this name." : "What your signers will see in their invitation."}
        error={state.field === "title" && !title.trim() ? state.error : undefined}
        required
      >
        <Input
          name="title"
          type="text"
          required
          placeholder="Mutual NDA"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            setTitleEdited(true);
          }}
        />
      </Field>
      <DialogFooter>
        <Button type="button" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={pending}>
          Upload and open builder
        </Button>
      </DialogFooter>
    </form>
  );
}
