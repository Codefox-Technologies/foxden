"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";

/** Nothing here publishes or sends. The studio's draft is offered only while the app's AI is ready. */
export function Translate({ what, options, studio, run }: { what: string; options: Array<{ code: string; label: string }>; studio: boolean; run: (prev: ActionState, form: FormData) => Promise<ActionState> }) {
  const [open, setOpen] = useState(false);
  const [how, setHow] = useState<"copy" | "studio">("copy");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Icon name="globe" /> Translate
      </Button>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Translate {what}</DialogTitle>
        <DialogDescription className="growth-dialog-desc">A translation is a draft of its own: nothing is published or sent until a person does it, as with anything else.</DialogDescription>
        <ActionForm
          action={run}
          footer={
            <FormActions>
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel={how === "studio" ? "The studio is translating…" : "Making it…"}>
                {how === "studio" ? "Draft it" : "Make the translation"}
              </SubmitButton>
            </FormActions>
          }
        >
          <div className="growth-stack">
            <Field label="Language">
              <Select name="language" defaultValue={options[0]?.code} required search={false}>
                {options.map((o) => (
                  <option key={o.code} value={o.code}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            {studio ? (
              <RadioCards
                name="how"
                legend="Start from"
                value={how}
                onValueChange={(v) => setHow(v as "copy" | "studio")}
                options={[
                  { value: "copy", label: "A copy", description: "Every block as it is, to translate by hand." },
                  { value: "studio", label: "Draft it with the studio", description: "The studio changes only words, never a link or a picture. You read it before you use it." },
                ]}
              />
            ) : (
              <input type="hidden" name="how" value="copy" />
            )}
          </div>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
