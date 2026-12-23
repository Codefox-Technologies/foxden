"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerOf, useHeld } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { NETWORKS } from "@/lib/social/networks";
import type { NetworkId } from "@/lib/social/networks/types";

export type SetSignature = (accountId: string, words: string) => Promise<{ error?: string; notice?: string }>;

/**
 * Counted toward its network's limit, and added after the words of every post to it unless a post leaves
 * it out.
 */
export function SignatureDialog({ account, words, open, onClose, save }: { account: { id: string; network: NetworkId; label: string; handle: string }; words: string | null; open: boolean; onClose: () => void; save: SetSignature }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  const [value, setValue] = useState(words ?? "");
  useEffect(() => {
    if (open) setValue(words ?? "");
  }, [open, words]);
  const run = (next: string) =>
    start(async () => {
      const done = await answerOf(save(account.id, next));
      if (done.error) {
        toast(done.error, { tone: "danger" });
        return;
      }
      toast(done.notice ?? "Saved.", { tone: "success" });
      onClose();
      router.refresh();
    });
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>{`Signature for ${account.label}, ${account.handle}`}</DialogTitle>
        <DialogDescription>Added after the words of every post to this account, unless a post leaves it out. Posts already scheduled keep what they had.</DialogDescription>
        <Field label="Signature" hint={`Counts toward ${account.label}'s ${NETWORKS[account.network].limits.text.max.toLocaleString("en-GB")}.`}>
          <Textarea value={value} onValueChange={setValue} rows={3} showCount maxLength={500} />
        </Field>
        <DialogFooter>
          {words ? (
            <Button variant="ghost" {...held("remove", () => run(""))}>
              Remove the signature
            </Button>
          ) : null}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" {...held("save", () => run(value))} disabled={pending || !value.trim()}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
