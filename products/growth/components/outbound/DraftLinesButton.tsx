"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/Toaster";

type Drafted = { contactId: string; line: string | null; error: string | null };

/**
 * A person the studio wrote no line for keeps their box as it was, with the reason under it. Nothing is
 * added or sent by asking.
 */
export function DraftLinesButton({ contactIds, draft }: { contactIds: string[]; draft: (contactIds: string[]) => Promise<ActionState & { lines?: Drafted[] }> }) {
  const [asking, setAsking] = useState(false);
  const ask = async () => {
    setAsking(true);
    try {
      const done = await answerOf(draft(contactIds));
      if (done.error) {
        toast(done.error, { tone: "danger" });
        return;
      }
      for (const l of done.lines ?? []) {
        const box = document.getElementById(`line-${l.contactId}`) as HTMLTextAreaElement | null;
        if (box && l.line) box.value = l.line;
        const why = document.getElementById(`line-why-${l.contactId}`);
        if (why) why.textContent = l.line ? "" : (l.error ?? "");
      }
      toast(done.notice ?? "Lines are in their boxes.", { tone: "success" });
    } finally {
      setAsking(false);
    }
  };
  return (
    <Button type="button" variant="secondary" loading={asking} onClick={() => void ask()} leading={<Icon name="sparkles" />}>
      Draft with AI
    </Button>
  );
}
