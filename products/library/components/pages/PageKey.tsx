"use client";

import { useEffect, useRef, useState } from "react";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { buttonClass, Field } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Input } from "@/packages/brand/react/inputs";
import { MenuItem } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { setPageKeyAction } from "@/app/(app)/actions";
import { BookmarkIcon } from "@/components/icons";

/**
 * A page's key in page info (0047; lib/pages/keys.ts), which a person reads as its fixed name: an app's or an agent's
 * own address for the page in its space, so it keeps writing to it wherever it is moved in the space and whatever it
 * is called. Its editors set, change or take it off here, and only they see it in the page's head; the server checks
 * the right, the form and that no other live page here has it. One dialog per page, opened from the fact ("Change") or
 * from More actions. A refusal is said once, in the dialog, where the name can be put right.
 */

const OPEN = "lib:page-key";
const open = () => window.dispatchEvent(new Event(OPEN));

/** "Give it a fixed name" in a page's More actions, for its editors: the dialog below. */
export function PageKeyMenuItem({ current }: { current: string | null }) {
  return (
    <MenuItem onSelect={open}>
      <span className="fx-menu-icon">
        <BookmarkIcon />
      </span>
      {current ? "Change its fixed name" : "Give it a fixed name"}
    </MenuItem>
  );
}

/** The fact's own way in, beside the line that says what a fixed name is for. */
export function PageKeyChange() {
  return (
    <button type="button" className={buttonClass({ variant: "ghost", size: "xs" })} onClick={open}>
      Change
    </button>
  );
}

export function PageKeyDialog({ pageId, current }: { pageId: string; current: string | null }) {
  const [shown, setShown] = useState(false);
  // Each opening draws the form afresh, so its field starts from the key saved last.
  const [opening, setOpening] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const show = () => {
      setOpening((n) => n + 1);
      setShown(true);
    };
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  useEffect(() => {
    if (shown) setTimeout(() => box.current?.querySelector<HTMLInputElement>('input[name="key"]')?.select());
  }, [shown]);
  return (
    <Dialog open={shown} onOpenChange={setShown}>
      <DialogContent closeLabel="Close">
        <DialogTitle>Fixed name for apps and agents</DialogTitle>
        <div ref={box}>
          <ActionForm
            key={opening}
            action={setPageKeyAction}
            className="lib-stack"
            // The dialog closes on the change, so what it did is said where the page is.
            onSuccess={(state) => {
              setShown(false);
              if (state.notice) toast(state.notice, { tone: "success" });
            }}
          >
            <input type="hidden" name="pageId" value={pageId} />
            <Field label="Fixed name" hint="An app or agent that saves to this name writes to this page, wherever it sits in this space and whatever its title becomes. Lower case, such as deck or room-home. Leave it blank to take it off.">
              <Input name="key" defaultValue={current ?? ""} maxLength={100} autoComplete="off" spellCheck={false} />
            </Field>
            <DialogFooter>
              <button type="submit" className="fx-btn fx-btn-primary">Save</button>
            </DialogFooter>
          </ActionForm>
        </div>
      </DialogContent>
    </Dialog>
  );
}
