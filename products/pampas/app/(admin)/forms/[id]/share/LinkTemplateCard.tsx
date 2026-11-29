"use client";

import { useRef, useState, useTransition } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { SettingsGroup } from "@/packages/brand/react/Frame";
import { Input } from "@/packages/brand/react/inputs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

const ERRORS: Record<string, string> = {
  template_invalid: "Enter an https URL containing the {token} placeholder.",
  origin_not_allowed: "The template's origin must be one of this form's allowed origins.",
};

export function LinkTemplateCard({
  initialTemplate,
  save,
}: {
  initialTemplate: string | null;
  save: (template: string | null) => Promise<{ error?: string }>;
}) {
  const [value, setValue] = useState(initialTemplate ?? "");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);

  function submit() {
    setError(undefined);
    startTransition(async () => {
      try {
        const template = value.trim() === "" ? null : value.trim();
        const result = await save(template);
        if (result.error) {
          setError(ERRORS[result.error] ?? result.error);
          inputRef.current?.focus();
          return;
        }
        toast(template === null ? "Link template removed" : "Link template saved", { tone: "success" });
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError("Link template not saved", err);
      }
    });
  }

  return (
    <SettingsGroup
      title="Respondent link template"
      description="Send recipients to your own site instead of the hosted form page."
    >
      <form
        className="grid justify-items-start gap-3 px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field
          className="w-full"
          label="Template"
          hint={<>An https URL containing {"{token}"}, on one of this form&apos;s allowed origins. Leave it empty to use the hosted link; the hosted link keeps working either way.</>}
          error={error}
        >
          <Input
            ref={inputRef}
            inputClassName="font-mono"
            spellCheck={false}
            value={value}
            placeholder="https://your-site.com/intake/{token}"
            onValueChange={(next) => {
              setValue(next);
              setError(undefined);
            }}
          />
        </Field>
        <Button type="submit" disabled={pending}>Save template</Button>
      </form>
    </SettingsGroup>
  );
}
