"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { toastError } from "@/packages/brand/react/Toaster";

export function ArchiveFormButton({ name, archive }: { name: string; archive: () => Promise<ActionState> }) {
  const confirm = useConfirm();
  return (
    <Button
      leading={<Icon name="archive" />}
      onClick={async () => {
        if (!(await confirm({ title: `Archive ${name}?`, message: "Its page will say the sign-up has closed, and it takes no more. Its sign-ups and the contacts they made stay.", confirmLabel: "Archive" }))) return;
        const done = await answerOf(archive(), `${name} is archived.`);
        if (done?.error) toastError("That did not work", done.error);
      }}
    >
      Archive
    </Button>
  );
}
