"use client";

import { useEffect, useState } from "react";
import { Button, Chip } from "@/packages/brand/react/controls";
import { ConfirmDialog, DialogDescription, Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Loading, SkeletonRows } from "@/packages/brand/react/Skeleton";
import { toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { listVersionsAction, restoreVersionAction } from "@/app/(admin)/forms/actions";
import type { PublishedVersion } from "@/lib/forms/versions";

const responsesOf = (n: number) => `${n} ${n === 1 ? "response" : "responses"}`;

/** Every published version, newest first, each one press from being the working copy again. */
export function HistoryDrawer({ formId, open, onClose, onRestored, disabled }: {
  formId: string;
  open: boolean;
  onClose: () => void;
  onRestored: () => void;
  /** Unsaved edits are on their way: restoring now would race them. */
  disabled: boolean;
}) {
  const [versions, setVersions] = useState<PublishedVersion[]>();
  const [picked, setPicked] = useState<PublishedVersion>();
  const [busy, setBusy] = useState(false);

  // Read on every open, so a version published a moment ago is in it.
  useEffect(() => {
    if (!open) return;
    let current = true;
    listVersionsAction(formId).then(
      (rows) => { if (current) setVersions(rows); },
      (error) => {
        if (isRedirect(error)) throw error;
        if (current) { toastError("Could not read the history", error); onClose(); }
      },
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onClose is a fresh closure on every render
  }, [open, formId]);

  async function restore(version: PublishedVersion) {
    setBusy(true);
    try {
      const result = await restoreVersionAction(formId, version.id);
      if (result.error) toastError(`Could not restore version ${version.number}`, result.error);
      else { onRestored(); return; }
    } catch (error) {
      if (isRedirect(error)) throw error;
      toastError(`Could not restore version ${version.number}`, error);
    }
    setBusy(false);
    setPicked(undefined);
  }

  return (
    <>
      <Drawer open={open} onClose={onClose}>
        <DrawerHeader title="History" />
        <DialogDescription className="fx-sr-only">Every published version of this form, newest first.</DialogDescription>
        {!versions ? (
          <Loading label="Reading the history"><SkeletonRows /></Loading>
        ) : versions.length === 0 ? (
          <EmptyState bare fox="stretch" title="Nothing published yet" hint="Each time you publish, that version is kept here." />
        ) : (
          <List label="Published versions">
            {versions.map((version) => (
              <ListItem
                key={version.id}
                wrap
                title={`Version ${version.number}`}
                sub={<><LocalTime at={version.publishedAt} format="datetime" />{version.by ? `, ${version.by}` : ""}, {responsesOf(version.responseCount)}</>}
                meta={version.live ? <Chip size="sm" tone="success">Live</Chip> : version.withdrawn ? <Chip size="sm" tone="quiet">Withdrawn</Chip> : undefined}
                trail={(
                  <Button type="button" size="sm" disabled={disabled} aria-label={`Restore version ${version.number}`} onClick={() => setPicked(version)}>
                    Restore
                  </Button>
                )}
              />
            ))}
          </List>
        )}
      </Drawer>
      <ConfirmDialog
        open={picked !== undefined}
        title={`Restore version ${picked?.number}?`}
        message="It replaces the questions, rules and theme you are editing. Respondents see no change until you publish."
        confirmLabel="Restore"
        tone="primary"
        busy={busy}
        onConfirm={() => { if (picked) void restore(picked); }}
        onCancel={() => setPicked(undefined)}
      />
    </>
  );
}
