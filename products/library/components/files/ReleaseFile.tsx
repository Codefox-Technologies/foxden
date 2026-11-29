"use client";

import { useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { buttonClass, Textarea } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { releaseFileAction } from "@/app/(app)/p/[id]/release/actions";

/**
 * An admin's release of a held file version (§16.4, lib/files/release.ts), from its row on the file's page:
 * what held it back, where the scanner found something (the value itself never shown), and a reason, which
 * the release and the audit keep. The action checks again that the person is an admin.
 */
export function ReleaseFile({ pageId, version, held, why, lines }: {
  pageId: string;
  version: number;
  held: "credential" | "not-scanned";
  /** Why it was not scanned, in words, when it was not. */
  why: string | null;
  /** Where the scanner found something, the value replaced. */
  lines: Array<{ line: number; text: string }>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={buttonClass({ size: "sm" })} onClick={() => setOpen(true)} aria-label={`Release version ${version}`}>
        Release
      </button>
      {open && (
        <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
          <DialogContent closeLabel="Close">
            <DialogTitle>Release version {version}</DialogTitle>
            <ActionForm action={releaseFileAction} onError={toastRefusal("Could not release it.")} className="lib-stack" onSuccess={() => setOpen(false)}>
              <input type="hidden" name="pageId" value={pageId} />
              <input type="hidden" name="version" value={version} />
              {held === "credential" ? (
                <>
                  <p>
                    Vulpes found something shaped like a credential in this version, so it cannot be shared, put in a room or exported, and agents cannot read it. Release it only
                    once you have looked and it is safe to leave Vulpes: a false alarm, or a value already rotated.
                  </p>
                  {lines.length > 0 && (
                    <div>
                      <p className="fx-hint">Where it was found (the value itself is not shown):</p>
                      <ul>
                        {lines.map((l) => (
                          <li key={l.line}>
                            <span className="lib-muted">Line {l.line}: </span>
                            <code>{l.text}</code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : (
                <p>
                  Vulpes could not scan this version{why ? ` (${why})` : ""}, so nobody knows whether it holds a credential. Download it and look before you release it: once
                  released, it may be shared, put in a room or exported, and agents may read it.
                </p>
              )}
              <label className="fx-field">
                <span className="fx-label">Why it may leave Vulpes</span>
                <Textarea name="reason" required maxLength={500} rows={3} placeholder="A sample key from the vendor's documentation, not a real one." />
              </label>
              <p className="fx-hint">The reason is kept with the release, and in the audit.</p>
              <DialogFooter>
                <button type="submit" className={buttonClass({ variant: "primary" })}>Release</button>
              </DialogFooter>
            </ActionForm>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
