"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Button, buttonClass, IconButton } from "@/packages/brand/react/controls";
import { Field, FormActions } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import type { FormInput } from "@/lib/forms/forms";
import { FORM_LIMITS } from "@/lib/forms/words";

/** Each an https address with nothing after it. */
export function AllowedSites({ initial, save, readOnly }: { initial: string[]; save: (input: FormInput) => Promise<ActionState>; readOnly: boolean }) {
  const [sites, setSites] = useState<string[]>(initial);
  const [next, setNext] = useState("");
  const add = () => {
    const v = next.trim().replace(/\/+$/, "");
    if (!v || sites.includes(v) || sites.length >= FORM_LIMITS.origins) return;
    setSites([...sites, v]);
    setNext("");
  };
  return (
    <ActionForm
      action={async () => save({ allowedOrigins: sites })}
      className="growth-stack"
      onSuccess={(state) => toast(state.notice ?? "Saved.", { tone: "success" })}
      footer={
        readOnly ? null : (
          <FormActions>
            <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving...">
              Save the sites
            </SubmitButton>
          </FormActions>
        )
      }
    >
      {sites.length === 0 ? <p className="growth-muted growth-form-sites-none">No site yet: add yours, and the code to paste shows here.</p> : null}
      <ul className="growth-form-sites" aria-label="Allowed sites">
        {sites.map((s) => (
          <li key={s} className="growth-form-site">
            <Icon name="globe" />
            <span className="growth-form-site-name">{s}</span>
            {readOnly ? null : (
              <IconButton
                aria-label={`Remove ${s}`}
                variant="ghost"
                onClick={() => {
                  // Nothing is saved until Save the sites.
                  const before = sites;
                  setSites(before.filter((x) => x !== s));
                  toast(`${s} taken off the list`, { action: { label: "Undo", onClick: () => setSites(before) } });
                }}
              >
                <Icon name="x" />
              </IconButton>
            )}
          </li>
        ))}
      </ul>
      {readOnly ? null : (
        <div className="growth-form-attr growth-form-sites-add">
          <Field label="Add a site" hint="Its address only, such as https://www.example.com.">
            <Input
              value={next}
              onValueChange={setNext}
              inputMode="url"
              placeholder="https://www.example.com"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
            />
          </Field>
          <Button type="button" variant="secondary" disabled={!next.trim() || sites.length >= FORM_LIMITS.origins} onClick={add}>
            <Icon name="plus" /> Add
          </Button>
        </div>
      )}
    </ActionForm>
  );
}
