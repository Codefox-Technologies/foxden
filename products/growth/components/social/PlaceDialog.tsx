"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;
export type ListBoards = (accountId: string) => Promise<{ boards?: Array<{ id: string; name: string }> | null; error?: string }>;

/**
 * A Pinterest board, chosen from the account's own where its posting service lists them, or a subreddit,
 * typed.
 */
export function PlaceDialog({ account, kind, value, open, onClose, save, boards }: { account: { id: string; label: string; handle: string }; kind: "board" | "subreddit"; value: string | null; open: boolean; onClose: () => void; save: Run; boards?: ListBoards }) {
  const router = useRouter();
  const [listed, setListed] = useState<Array<{ id: string; name: string }> | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!open || kind !== "board" || !boards) return;
    let live = true;
    void answerOf(boards(account.id)).then((r) => {
      if (!live) return;
      if (r.error) setSaid(r.error);
      setListed(r.boards ?? null);
    });
    return () => {
      live = false;
    };
  }, [open, kind, boards, account.id]);
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? null : onClose())}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{kind === "board" ? "Pinterest board" : "Subreddit"}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">
          {kind === "board" ? `The board ${account.handle}'s pins go to. Every pin to it after goes there.` : `The subreddit ${account.handle}'s posts go to (u_yourname for its own profile). Every post to it after goes there.`}
        </DialogDescription>
        <ActionForm
          action={save}
          onSuccess={(state) => {
            if (state.notice) toast(state.notice, { tone: "success" });
            onClose();
            router.refresh();
          }}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">
                Save
              </SubmitButton>
            </FormActions>
          }
        >
          <input type="hidden" name="account" value={account.id} />
          {kind === "board" && listed?.length ? (
            <Field label="Board">
              <Select name="place" defaultValue={value ?? listed[0]!.id}>
                {listed.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label={kind === "board" ? "Board id" : "Subreddit"} hint={kind === "board" ? (said ?? "The board's id, as its posting service names it. Empty to clear it.") : "Such as woodworking. Empty to clear it."}>
              <Input name="place" defaultValue={value ?? ""} autoComplete="off" spellCheck={false} />
            </Field>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
