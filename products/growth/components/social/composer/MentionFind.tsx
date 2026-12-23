"use client";

import { answerOf } from "@/components/shell/answers";
import { Combobox, type LoadOptions } from "@/packages/brand/react/Combobox";
import { Field } from "@/packages/brand/react/Form";
import { findHandlesAction } from "@/app/(app)/posts/actions";

/**
 * Puts `@handle` where the caret was, so the mention links when it goes. Nothing is chosen until the
 * person picks.
 */
export function MentionFind({ accountId, label, onPick }: { accountId: string; label: string; onPick: (mention: string) => void }) {
  const load: LoadOptions = async (query) => {
    const answer = await answerOf(findHandlesAction(accountId, query));
    if ("error" in answer) throw new Error(answer.error);
    return answer.handles.map((h) => ({ value: h.handle, label: `@${h.handle}`, ...(h.name ? { detail: h.name } : {}) }));
  };
  return (
    <Field label={`Find a handle on ${label}`} hint="Type a name or the start of a handle; choosing one puts it in the text.">
      <Combobox value="" loadOptions={load} onValueChange={(v) => (v ? onPick(`@${v} `) : undefined)} emptyText="No account matches." size="sm" />
    </Field>
  );
}
