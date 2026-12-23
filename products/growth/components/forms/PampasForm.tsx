"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { CheckboxGroup } from "@/packages/brand/react/Choice";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/Toaster";

/**
 * It always confirms each address by email, with no switch: anyone can type an address into a public
 * Pampas form.
 */
export function PampasFormSettings({
  initial,
  topics,
  save,
}: {
  initial: { name: string; topicIds: string[] };
  topics: ReadonlyArray<{ id: string; name: string }>;
  save: (input: { name: string; topicIds: string[] }) => Promise<ActionState>;
}) {
  const [name, setName] = useState(initial.name);
  const [topicIds, setTopicIds] = useState(initial.topicIds);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const done = await answerOf(save({ name, topicIds }));
      if (done.error) toastError("Not saved", done.error);
      else toast("Saved.", { tone: "success" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="growth-stack">
      <Field label="Name" required>
        <Input value={name} maxLength={120} onValueChange={setName} />
      </Field>
      <CheckboxGroup label="Topics" hint="Everyone who signs up joins each one ticked, once they confirm their address by email." value={topicIds} onValueChange={(v) => setTopicIds(v as string[])} options={topics.map((t) => ({ value: t.id, label: t.name }))} />
      <div className="growth-actions">
        <Button type="button" variant="primary" loading={busy} loadingLabel="Saving…" onClick={() => void go()}>
          Save
        </Button>
      </div>
    </div>
  );
}
