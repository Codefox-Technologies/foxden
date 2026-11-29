"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Field, Input, Select } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { createTemplateAction, type CreateTemplateState } from "./actions";
import { RichTextEditor } from "./rich-text-editor";

/** Create form for the "New template" modal on the Templates tab. */
export function TemplateCreateForm({ brands }: { brands: { id: string; name: string }[] }) {
  const [bodyHtml, setBodyHtml] = useState("<p>Hi {{firstName}},</p><p></p>");
  const [state, action, pending] = useActionState<CreateTemplateState, FormData>(
    createTemplateAction,
    {},
  );
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("templateCreated"));

  return (
    <form ref={formRef} action={action} className="space-y-4">
      <Field label="Brand">
        <Select name="brandId" required defaultValue={brands[0]?.id ?? ""}>
          {brands.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name">
          <Input name="name" required placeholder="Follow-up 4" />
        </Field>
        <Field label="Slug" hint="Lowercase id used by sequences & rules. Auto from name if blank.">
          <Input name="slug" placeholder="followup-4" />
        </Field>
      </div>
      <Field label="Subject">
        <Input name="subject" required placeholder="Quick question about {{companyName}}" />
      </Field>
      <Field label="Body">
        <RichTextEditor name="bodyHtml" value={bodyHtml} onChange={setBodyHtml} ariaLabel="Body" />
      </Field>
      <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <input type="checkbox" name="isActive" defaultChecked className="size-4 accent-primary" />
        Active
      </label>
      <ModalFooter
        label="Create template"
        pendingLabel="Creating…"
        error={state.error}
        extra={state.ok ? <span className="text-xs text-success-600">Template created.</span> : null}
      />
    </form>
  );
}
