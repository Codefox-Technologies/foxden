"use client";

import { useEffect, useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "@/components/settings/saved";
import { buttonClass } from "@/packages/brand/react/controls";
import { Checkbox, RadioGroup } from "@/packages/brand/react/Choice";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { MenuItem } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { setPageClassificationAction } from "@/app/(app)/actions";
import { LockIcon } from "@/components/icons";

/**
 * How a page is marked, in page info (0059; lib/pages/classification.ts): internal, for clients or not marked, and
 * confidential. A room refuses a page marked internal or confidential. Its editors change it here; the server checks
 * the right. One dialog per page, opened from the fact's Change or from More actions ("Mark as").
 */

const OPEN = "lib:page-classification";
const open = () => window.dispatchEvent(new Event(OPEN));

export interface Marks {
  audience: "internal" | "client" | null;
  confidential: boolean;
}

/** "Mark as" in a page's More actions, for its editors. */
export function PageClassificationMenuItem() {
  return (
    <MenuItem onSelect={open}>
      <span className="fx-menu-icon">
        <LockIcon />
      </span>
      Mark as
    </MenuItem>
  );
}

/** The fact's own way in. */
export function PageClassificationChange() {
  return (
    <button type="button" className={buttonClass({ variant: "ghost", size: "xs" })} onClick={open}>
      Change
    </button>
  );
}

const AUDIENCES = [
  { value: "", label: "Not marked", description: "Anyone who edits it may put it in a room." },
  { value: "internal", label: "Internal", description: "For people inside the organisation only: no room shows it." },
  { value: "client", label: "For clients", description: "Written to be sent, in a room or a share." },
];

export function PageClassificationDialog({ pageId, current }: { pageId: string; current: Marks }) {
  const [shown, setShown] = useState(false);
  // Each opening draws the form afresh, from the marks saved last.
  const [opening, setOpening] = useState(0);
  useEffect(() => {
    const show = () => {
      setOpening((n) => n + 1);
      setShown(true);
    };
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  return (
    <Dialog open={shown} onOpenChange={setShown}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Mark this page</DialogTitle>
        <ActionForm
          key={opening}
          action={setPageClassificationAction} onError={toastRefusal("Could not mark the page.")}
          className="lib-stack"
          onSuccess={(state) => {
            setShown(false);
            if (state.notice) toast(state.notice, { tone: "success" });
          }}
        >
          <input type="hidden" name="pageId" value={pageId} />
          <RadioGroup name="audience" legend="Who it is for" defaultValue={current.audience ?? ""} options={AUDIENCES} />
          <Checkbox name="confidential" defaultChecked={current.confidential} label="Confidential" description="No room shows it, whoever it is for." />
          <DialogFooter>
            <button type="submit" className="fx-btn fx-btn-primary">Save</button>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
