"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  deleteDocumentAction,
  templatizeAction,
  voidDocumentAction,
} from "@/app/(dashboard)/documents/actions";
import type { InUseWords } from "@/lib/documents/template-view";
import type { DocumentStatus } from "@/lib/lifecycle";
import { archiveConfirm, deleteConfirm, useArchive } from "@/components/dashboard/ArchiveActions";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { RowActions } from "@/packages/brand/react/RowActions";
import { isRedirect, toast, toastError } from "@/packages/brand/react/toast-store";

/**
 * Destructive and save-as-template controls for the detail header, behind
 * one ⋯ at the header's end — the same menu each row of the list carries.
 *
 * One destructive entry, chosen by where the document is. While it is
 * pending, signers hold live links and the honest action is Void — deleting
 * it there would cut them off with no audit event and no VOIDED stamp, so the
 * service refuses it. Everywhere else (draft, voided, declined, expired,
 * completed) the answer is Delete, which retires the row without touching the
 * evidence the document already produced; the confirm says what survives.
 */
export default function DocumentActions({
  docId,
  title,
  status,
  kind,
  canRemove,
  inUse,
}: {
  docId: string;
  title: string;
  status: DocumentStatus;
  kind: string;
  /** Void and Delete are its owner's and a manager's (`canRemoveDocument`); nobody else is offered them. */
  canRemove: boolean;
  /** A template's use (`inUseWords`), said before it is archived or deleted. */
  inUse?: InUseWords | null;
}) {
  const router = useRouter();
  const { archive } = useArchive();
  const [templating, setTemplating] = useState(false);

  return (
    <>
    <RowActions
      label={`Actions for ${title}`}
      actions={[
        {
          label: "Save as template",
          hidden: kind !== "document",
          // Asks for the template's name first; the dialog does the saving.
          run: () => setTemplating(true),
        },
        // Out of the lists, back with Undo or from the Archive (0039); this page then goes to the list.
        {
          label: "Archive",
          hidden: status === "pending",
          run: () => archive(docId, title, true),
          confirm: archiveConfirm(title, inUse),
        },
        status === "pending"
          ? {
              label: "Void",
              tone: "danger",
              hidden: !canRemove,
              run: () => voidDocumentAction(docId),
              done: `${title} is void. Its signing links no longer work.`,
              confirm: {
                // Canon 10: a destructive confirm names the document and what
                // it discards.
                title: `Void ${title}?`,
                message:
                  "Every signer's link stops working and nobody can sign it again. What was signed so far stays in its record, marked void. This can't be undone.",
                confirmLabel: "Void document",
              },
            }
          : {
              label: "Delete",
              tone: "danger",
              hidden: !canRemove,
              run: async () => {
                const res = await deleteDocumentAction(docId);
                // This page is the deleted document; staying on it would
                // render a 404.
                if (!res.error) router.push("/documents");
                return res;
              },
              done: `Deleted ${title}`,
              confirm: deleteConfirm(title, status, inUse),
            },
      ]}
    />
    {templating && <SaveAsTemplateDialog docId={docId} title={title} onClose={() => setTemplating(false)} />}
    </>
  );
}

/**
 * Name the template, then save it. One save per dialog: the ref holds the
 * button shut from the first press until the save fails (success navigates to
 * the new template), so a double click cannot make two templates.
 */
function SaveAsTemplateDialog({ docId, title, onClose }: { docId: string; title: string; onClose(): void }) {
  const [name, setName] = useState(title);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const trimmed = name.trim();

  async function save() {
    if (inFlight.current || !trimmed) return;
    inFlight.current = true;
    setBusy(true);
    try {
      // Success redirects to the new template; only errors return.
      const res = await templatizeAction(docId, trimmed);
      if (res?.error) toast("Save as template", { tone: "danger", description: res.error });
    } catch (e) {
      if (isRedirect(e)) {
        toast(`Saved ${trimmed} as a template`);
        return;
      }
      toastError("Save as template", e);
    }
    inFlight.current = false;
    setBusy(false);
  }

  return (
    <Dialog open onClose={onClose}>
      <DialogContent size="sm" dismissible={!busy}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogTitle>Save as template</DialogTitle>
          <DialogDescription>
            Every draft made from the template starts with this document&apos;s file, recipients and fields.
          </DialogDescription>
          <Field label="Template name" required>
            <Input value={name} onValueChange={setName} autoComplete="off" autoFocus />
          </Field>
          <DialogFooter>
            <Button type="button" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!trimmed}>
              Save template
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
