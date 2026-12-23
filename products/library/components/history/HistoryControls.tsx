"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { Input } from "@/packages/brand/react/controls";
import { DatePicker } from "@/packages/brand/react/DateField";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { nameVersionAction, recordSentAction, restoreVersionAction, withdrawSentAction } from "@/app/(app)/p/[id]/history/actions";
import { REVERT_CONFIRM, useRevertSession } from "@/components/history/RevertSession";
import { focusWhenDrawn } from "@/components/focus-when-drawn";
import { newKey } from "@/components/new-key";

function restoreVersion(pageId: string, version: number, baseVersion: number | null) {
  const form = new FormData();
  form.set("pageId", pageId);
  form.set("version", String(version));
  form.set("baseVersion", baseVersion === null ? "" : String(baseVersion));
  form.set("idempotencyKey", newKey());
  return restoreVersionAction({}, form);
}

function focusVersion(version: number | undefined) {
  if (version === undefined) return;
  void focusWhenDrawn(() => document.querySelector<HTMLElement>(`#version-${version} a[aria-label="Read version ${version}"]`));
}

/**
 * Nothing is rewritten, so there is nothing to confirm. Undo restores the version that was newest before,
 * as one more version.
 */
function useRestore(pageId: string, version: number, baseVersion: number | null) {
  const router = useRouter();
  return async () => {
    const result = await restoreVersion(pageId, version, baseVersion);
    if (result.error) return result;
    router.refresh();
    const made = result.version;
    focusVersion(made);
    toast(result.notice ?? "Restored.", {
      tone: "success",
      duration: 8000,
      action:
        baseVersion !== null && made !== undefined
          ? {
              label: "Undo",
              onClick: () =>
                void restoreVersion(pageId, baseVersion, made).then(
                  (back) => {
                    if (back.error) return void toastError("Could not undo it", new Error(back.error));
                    toast(`Back to version ${baseVersion}'s text, as version ${back.version}.`);
                    router.refresh();
                    focusVersion(back.version);
                  },
                  (error) => toastError("Could not undo it", error),
                ),
            }
          : undefined,
    });
  };
}

export function VersionActions({ pageId, version, name, changesHref, canRestore, canName, baseVersion, sessionId }: {
  pageId: string;
  version: number;
  name: string | null;
  /** Its changes against the version before it; null for the first. */
  changesHref: string | null;
  canRestore: boolean;
  canName: boolean;
  baseVersion: number | null;
  sessionId: string | null;
}) {
  const [naming, setNaming] = useState(false);
  const [recording, setRecording] = useState(false);
  const { revert } = useRevertSession(sessionId ?? "");
  const restore = useRestore(pageId, version, baseVersion);
  const actions: RowAction[] = [
    { label: "Changes", href: changesHref ?? "", hidden: !changesHref },
    { label: "Restore", hidden: !canRestore, run: restore },
    { label: name ? "Rename" : "Name", hidden: !canName, run: () => setNaming(true) },
    { label: "Record as sent", hidden: !canName, run: () => setRecording(true) },
    { label: "Revert this session", tone: "danger", hidden: !sessionId || !canName, confirm: REVERT_CONFIRM, run: () => revert() },
  ];
  return (
    <>
      <RowActions label={`Actions for version ${version}`} actions={actions} />
      {naming && <NameVersionDialog pageId={pageId} version={version} name={name} onClose={() => setNaming(false)} />}
      {recording && <RecordSentDialog pageId={pageId} version={version} onClose={() => setRecording(false)} />}
    </>
  );
}

export function RestoreVersion({ pageId, version, baseVersion, label = "Restore", primary = false }: { pageId: string; version: number; baseVersion: number | null; label?: string; primary?: boolean }) {
  const [pending, start] = useTransition();
  // A second press would make a second version: the button stays shut from the first press until the refreshed
  // screen has a new newest version (baseVersion), which draws this button afresh.
  const [done, setDone] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    busy.current = false;
    setDone(false);
  }, [baseVersion]);
  const restore = useRestore(pageId, version, baseVersion);
  return (
    <button
      type="button"
      className={`fx-btn${primary ? " fx-btn-primary" : ""}`}
      disabled={pending || done}
      aria-busy={pending || done}
      aria-label={label === "Restore" ? `Restore version ${version}` : undefined}
      onClick={() => {
        if (busy.current) return;
        busy.current = true;
        start(async () => {
          try {
            const result = await restore();
            if (result?.error) {
              toastError("Could not restore it", new Error(result.error));
              busy.current = false;
            } else setDone(true);
          } catch (error) {
            toastError("Could not restore it", error);
            busy.current = false;
          }
        });
      }}
    >
      {pending || done ? "Restoring…" : label}
    </button>
  );
}

/** The history screen's controls. Each server action re-checks the person's right; these only draw. */

export function HistoryFilter({ action, named }: { action: string; named: boolean }) {
  return (
    <form action={action} method="get" className="lib-row">
      <Segmented
        label="Show versions"
        name="show"
        submitOnChange
        size="sm"
        defaultValue={named ? "named" : "all"}
        options={[
          { value: "all", label: "All" },
          { value: "named", label: "Named" },
        ]}
      />
    </form>
  );
}

/** Names a version, or clears its name: what rooms and share links pin first. A name means one version of the page. */
function NameVersionDialog({ pageId, version, name, onClose }: { pageId: string; version: number; name: string | null; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Name version {version}</DialogTitle>
        <ActionForm action={nameVersionAction} className="lib-stack" onSuccess={onClose} onError={(state) => toastError("The version was not named", new Error(state.error))}>
          <input type="hidden" name="pageId" value={pageId} />
          <input type="hidden" name="version" value={version} />
          <label className="fx-field">
            <span className="fx-label">Name</span>
            <Input name="name" defaultValue={name ?? ""} maxLength={120} autoComplete="off" placeholder="Sent to Northwind, v2" />
          </label>
          <p className="fx-hint">Leave it empty to clear the name. A name means one version of this page, so each is used once.</p>
          <DialogFooter>
            <button type="submit" className="fx-btn fx-btn-primary">Save</button>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function RecordSentDialog({ pageId, version, onClose }: { pageId: string; version: number; onClose: () => void }) {
  const max = today();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Record version {version} as sent</DialogTitle>
        <ActionForm
          action={recordSentAction}
          className="lib-stack"
          onError={(state) => toastError("It was not recorded as sent", new Error(state.error))}
          onSuccess={(state) => {
            onClose();
            if (state.notice) toast(state.notice, { tone: "success" });
          }}
        >
          <input type="hidden" name="pageId" value={pageId} />
          <input type="hidden" name="version" value={version} />
          <p className="fx-hint">For a version that went out another way, such as from your own mail or in a meeting. It then counts as sent, as a room or a share does, so it is the version you signed off.</p>
          {/* The suite's date field, never the browser's own. */}
          <DatePicker label="Sent on" name="sentOn" defaultValue={max} max={max} min="2000-01-01" required />
          <label className="fx-field">
            <span className="fx-label">How it went (optional)</span>
            <Input name="note" maxLength={140} autoComplete="off" placeholder="By email, from Bastian" />
          </label>
          <p className="fx-hint">Leave addresses out: say how it went, not to whom.</p>
          <DialogFooter>
            <button type="submit" className="fx-btn fx-btn-primary">Record</button>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function WithdrawSent({ pageId, sendId, version, sentOn, note }: { pageId: string; sendId: string; version: number; sentOn: string; note: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="fx-btn fx-btn-ghost fx-btn-xs"
      disabled={pending}
      aria-label={`Withdraw the record of version ${version} sent on ${sentOn}`}
      onClick={() =>
        start(async () => {
          let result;
          try {
            result = await withdrawSentAction(pageId, sendId);
          } catch (error) {
            return void toastError("Could not withdraw it", error);
          }
          if (result.error) return void toastError("Could not withdraw it", new Error(result.error));
          router.refresh();
          toast(result.notice ?? "Withdrawn.", {
            duration: 8000,
            action: {
              label: "Undo",
              onClick: () => {
                const form = new FormData();
                form.set("pageId", pageId);
                form.set("version", String(version));
                form.set("sentOn", sentOn);
                form.set("note", note ?? "");
                void recordSentAction({}, form).then(
                  (back) => {
                    if (back.error) return void toastError("Could not undo it", new Error(back.error));
                    toast(`Version ${version} recorded as sent again.`);
                    router.refresh();
                  },
                  (error) => toastError("Could not undo it", error),
                );
              },
            },
          });
        })
      }
    >
      Withdraw
    </button>
  );
}
