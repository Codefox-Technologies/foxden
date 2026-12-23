"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions, FormGrid } from "@/packages/brand/react/FormLayout";
import { toast } from "@/packages/brand/react/Toaster";
import type { ReleaseTemplateChoice } from "@/lib/studio/corsac/releases";

/** Save checks the template in Corsac and keeps it only if it holds. */
export function ReleaseTemplateForm({
  templates,
  chosen,
  save,
}: {
  templates: ReleaseTemplateChoice[];
  chosen: { templateId: string | null; role: string | null; wordsField: string | null; nameField: string | null; withdrawField: string | null };
  save: (prev: ActionState, form: FormData) => Promise<ActionState>;
}) {
  const router = useRouter();
  const [templateId, setTemplateId] = useState(chosen.templateId ?? templates[0]?.id ?? "");
  const t = templates.find((x) => x.id === templateId) ?? null;
  const [role, setRole] = useState(chosen.role && t?.roles.includes(chosen.role) ? chosen.role : (t?.roles[0] ?? ""));
  const boxes = (t?.textBoxes ?? []).filter((b) => b.role === role);
  /** What is chosen, if it is one of the role's boxes, or the role's box at `at`. */
  const start = (picked: string | null, at: number) => (picked && boxes.some((b) => b.id === picked) ? picked : (boxes[at]?.id ?? ""));
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        if (state.notice) toast(state.notice, { tone: "success" });
        router.refresh();
      }}
      footer={
        <FormActions>
          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Checking it in Corsac…">
            Save
          </SubmitButton>
        </FormActions>
      }
    >
      <FormGrid columns={2}>
        <Field label="Release template" hint="A template your organisation shares with members in Corsac.">
          <Select
            name="template_id"
            value={templateId}
            onChange={(e) => {
              const next = templates.find((x) => x.id === e.currentTarget.value);
              setTemplateId(e.currentTarget.value);
              setRole(next?.roles[0] ?? "");
            }}
          >
            {templates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Who signs" hint="The template's role for the customer.">
          <Select name="role" value={role} onChange={(e) => setRole(e.currentTarget.value)}>
            {(t?.roles ?? []).map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        </Field>
        {(
          [
            { name: "words_field", label: "Box for their words", hint: "Filled with their exact words and locked.", picked: chosen.wordsField },
            { name: "name_field", label: "Box for their name", hint: "The name they are quoted by and its detail line, locked.", picked: chosen.nameField },
            { name: "withdraw_field", label: "Box for the withdraw link", hint: "How to stop being quoted at any time, locked.", picked: chosen.withdrawField },
          ] as const
        ).map((box, i) => (
          <Field key={box.name} label={box.label} hint={box.hint}>
            <Select key={`${templateId}:${role}:${box.name}`} name={box.name} defaultValue={start(box.picked, i)}>
              {boxes.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </FormGrid>
    </ActionForm>
  );
}
