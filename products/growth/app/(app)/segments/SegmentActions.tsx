"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { SEGMENT_LIMITS } from "@/lib/audience/rules/words";

/** Apart from Archive, so a phone's head can fold each behind More and keep Edit in sight. */
export function FreezeSegment({
  segmentId,
  name,
  frozenName,
  freeze,
}: {
  segmentId: string;
  name: string;
  frozenName: string;
  freeze: (id: string, name: string) => Promise<{ error?: string; id?: string; count?: number }>;
}) {
  const router = useRouter();
  const [freezing, setFreezing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const done = await answerOf(freeze(segmentId, String(new FormData(event.currentTarget).get("name") ?? "")));
      if (done.error) {
        setRefusal(refused(done));
        return;
      }
      toast(`Frozen: ${done.count === 1 ? "1 contact" : `${done.count ?? 0} contacts`}, for good`, { tone: "success" });
      setFreezing(false);
      router.push(`/segments/${done.id}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={freezing} onOpenChange={(open) => (setFreezing(open), setRefusal(null))}>
      <Button onClick={() => setFreezing(true)} leading={<Icon name="snowflake" />}>
        Freeze
      </Button>
      <DialogContent size="sm" closeLabel="Close" dismissible={!busy}>
        <form className="growth-stack" onSubmit={submit}>
          <DialogTitle>Freeze {name}</DialogTitle>
          <DialogDescription>
            The contacts it holds today are copied into a new frozen segment that never changes, for a list you can come back to. This segment goes on as it is.
          </DialogDescription>
          {refusal ? <Alert tone="danger">{refusal}</Alert> : null}
          <Field label="The frozen segment's name" required>
            <Input name="name" defaultValue={frozenName} maxLength={SEGMENT_LIMITS.name} autoComplete="off" required />
          </Field>
          <DialogFooter>
            <Button type="button" onClick={() => setFreezing(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              Freeze
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ArchiveSegment({ segmentId, name, archive }: { segmentId: string; name: string; archive: (id: string) => Promise<{ error?: string }> }) {
  const router = useRouter();
  const confirm = useConfirm();
  return (
    <Button
      onClick={async () => {
        if (
          !(await confirm({
            title: `Archive ${name}?`,
            message: "It leaves the list of segments and cannot be changed or sent to. What it was stays readable.",
            confirmLabel: "Archive",
          }))
        )
          return;
        const done = await answerOf(archive(segmentId));
        if (done.error) return toastError("That did not work", done.error);
        toast("Segment archived", { tone: "success" });
        router.push("/segments");
      }}
      leading={<Icon name="archive" />}
    >
      Archive
    </Button>
  );
}

export function RestoreSegment({ segmentId, name, restore }: { segmentId: string; name: string; restore: (id: string) => Promise<{ error?: string }> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      loading={busy}
      leading={<Icon name="archive-restore" />}
      onClick={async () => {
        setBusy(true);
        try {
          const done = await answerOf(restore(segmentId));
          if (done.error) return toastError("That did not work", done.error);
          toast(`${name} is back`, { tone: "success" });
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      Restore
    </Button>
  );
}
