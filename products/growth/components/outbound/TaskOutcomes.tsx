"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";

type Door = (prev: ActionState, form: FormData) => Promise<ActionState>;

export function TaskOutcomes({ name, fields, connect, record }: { name: string; fields: Record<string, string>; connect: boolean; record: Door }) {
  const router = useRouter();
  const send = (outcome: string) => async () => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set("outcome", outcome);
    const done = await answerOf(record({}, form));
    if (!done.error) {
      toast(done.notice ?? "Recorded.", { tone: "success" });
      router.refresh();
    }
    return done;
  };
  const actions: RowAction[] = [{ label: "They replied", run: send("replied_linkedin") }, ...(connect ? [{ label: "We are connected", run: send("connected_linkedin") }] : [])];
  return <RowActions label={`What came of it, for ${name}`} actions={actions} />;
}
