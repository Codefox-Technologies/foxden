"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  archiveDocumentAction,
  deleteDocumentAction,
  restoreDocumentAction,
} from "@/app/(dashboard)/documents/actions";
import type { InUseWords } from "@/lib/documents/template-view";
import type { DocumentStatus } from "@/lib/lifecycle";
import { useConfirm } from "@/packages/brand/react/Dialog";
import type { ConfirmOptions } from "@/packages/brand/react/overlay";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/toast-store";

/**
 * The Archive's controls (0039). Archive is reversible, so it asks nothing and
 * offers Undo; Delete is the tombstone, which can't be restored, so it asks
 * first and says what survives it.
 */

/** Delete's confirm, wherever it is offered. A template in use says how first (`inUseWords`). */
export function deleteConfirm(title: string, status: DocumentStatus | string, inUse?: InUseWords | null): ConfirmOptions {
  const message =
    status === "completed"
      ? "It can't be restored. Anyone who signed keeps their copy, and its verify link keeps working."
      : "It can't be restored.";
  return {
    title: `Delete "${title}" permanently?`,
    message: inUse ? `${inUse.deleting} ${message}` : message,
    confirmLabel: "Delete permanently",
  };
}

/** Archive asks nothing, except of a template an integration draws from. */
export function archiveConfirm(title: string, inUse?: InUseWords | null): ConfirmOptions | undefined {
  return inUse?.archiving
    ? { title: `Archive "${title}"?`, message: inUse.archiving, confirmLabel: "Archive", tone: "primary" }
    : undefined;
}

/** Archive and Restore, each answering with the den toast. `leave` is for the document's own page. */
export function useArchive() {
  const router = useRouter();

  async function restore(docId: string, title: string) {
    const res = await restoreDocumentAction(docId);
    if (res.error) toastError(`Could not restore ${title}`, res.error);
    else toast(`Restored ${title}`, { tone: "success" });
    router.refresh();
    return res;
  }

  async function archive(docId: string, title: string, leave = false) {
    const res = await archiveDocumentAction(docId);
    if (res.error) return res;
    if (leave) router.push("/documents");
    toast(`Archived ${title}`, { action: { label: "Undo", onClick: () => void restore(docId, title) } });
    router.refresh();
    return res;
  }

  return { archive, restore };
}

/** A row's ⋯ on the Documents, Templates and Archive lists. */
export function DocumentRowActions({
  docId,
  title,
  status,
  template,
  readOnly,
  archived,
  canRemove,
  inUse,
}: {
  docId: string;
  title: string;
  status: DocumentStatus;
  template: boolean;
  readOnly: boolean;
  archived: boolean;
  /** Delete is its owner's and a manager's (`canRemoveDocument`); nobody else is offered it. */
  canRemove: boolean;
  /** A template's use (`inUseWords`), said before it is archived or deleted. */
  inUse?: InUseWords | null;
}) {
  const { archive, restore } = useArchive();
  // Everything but pending: a live document's signers hold links, and Void, on
  // the document's own page, is the honest first step. The service refuses it anyway.
  const putAway = status === "pending" || readOnly;
  return (
    <RowActions
      label={`Actions for ${title}`}
      actions={[
        { label: "Open", href: `/documents/${docId}` },
        // A template is the thing a list of people is sent.
        { label: "Bulk send", href: `/documents/${docId}/bulk`, hidden: !template || archived },
        { label: "Archive", hidden: putAway || archived, run: () => archive(docId, title), confirm: archiveConfirm(title, inUse) },
        { label: "Restore", hidden: !archived || readOnly, run: async () => void (await restore(docId, title)) }, // restore says its own error
        {
          label: archived ? "Delete permanently" : "Delete",
          tone: "danger",
          hidden: putAway || !canRemove,
          run: () => deleteDocumentAction(docId),
          done: `Deleted ${title}`,
          confirm: deleteConfirm(title, status, inUse),
        },
      ]}
    />
  );
}

/** Restore and Delete permanently, in an archived document's read-only note. */
export function ArchivedNoteActions({
  docId,
  title,
  status,
  canRemove,
  inUse,
}: {
  docId: string;
  title: string;
  status: DocumentStatus;
  /** Delete permanently is its owner's and a manager's (`canRemoveDocument`). */
  canRemove: boolean;
  inUse?: InUseWords | null;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const { restore } = useArchive();
  const [busy, setBusy] = useState(false);

  async function run(job: () => Promise<unknown>) {
    setBusy(true);
    try {
      await job();
    } catch (e) {
      toastError("That did not work", e);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!(await confirm(deleteConfirm(title, status, inUse)))) return;
    const res = await deleteDocumentAction(docId);
    if (res.error) return void toastError(`Could not delete ${title}`, res.error);
    // This page is the deleted document; staying on it would render a 404.
    router.push("/documents/archive");
    toast(`Deleted ${title}`);
  }

  return (
    <>
      <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void run(() => restore(docId, title))}>
        Restore
      </button>
      {canRemove && (
        <button type="button" className="fx-btn fx-btn-sm fx-btn-danger" disabled={busy} onClick={() => void run(remove)}>
          Delete permanently
        </button>
      )}
    </>
  );
}
