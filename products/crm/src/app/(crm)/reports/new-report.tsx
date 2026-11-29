"use client";

import { useState } from "react";
import { useActionState } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { Dialog } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { ModalContent, ModalFooter } from "@/components/modal";
import { Field, Input, Select } from "@/components/ui";
import { createDashboardAction, type DashboardActionState } from "../dashboard/actions";

/**
 * "New report": blank with a name, or from one of the templates (Bastian,
 * "I would prefer to configure the report ... myself on Fennec"). A
 * report is a dashboard, so it is the dashboard's own create, opening the new
 * report ready to edit.
 */
export function NewReportButton({ templates }: { templates: Array<{ key: string; name: string }> }) {
  const t = useTranslations("reports.home");
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<DashboardActionState, FormData>(createDashboardAction, {});
  return (
    <>
      <button type="button" className={buttonClass({ variant: "primary" })} onClick={() => setOpen(true)}>
        <Plus className="size-4" aria-hidden />
        {t("new")}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <ModalContent title={t("new")} description={t("newHint")} closeLabel={t("close")} record={null}>
          <form action={action} className="space-y-4">
            <Field label={t("startFrom")}>
              <Select name="from" defaultValue="">
                <option value="">{t("blank")}</option>
                {templates.map((template) => (
                  <option key={template.key} value={`template:${template.key}`}>
                    {template.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("name")} hint={t("nameHint")}>
              <Input name="name" maxLength={80} />
            </Field>
            {state.error ? (
              <p role="alert" className="text-sm text-danger-700">
                {state.error}
              </p>
            ) : null}
            <ModalFooter label={pending ? t("creating") : t("create")} disabled={pending} />
          </form>
        </ModalContent>
      </Dialog>
    </>
  );
}

/** A template's card: one press makes the report and opens it. */
export function TemplateCard({ templateKey, name, description }: { templateKey: string; name: string; description: string }) {
  const t = useTranslations("reports.home");
  const [state, action, pending] = useActionState<DashboardActionState, FormData>(createDashboardAction, {});
  return (
    <form action={action} className="flex h-full flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4">
      <input type="hidden" name="from" value={`template:${templateKey}`} />
      <div className="min-w-0">
        <p className="text-sm font-semibold">{name}</p>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      {state.error ? (
        <p role="alert" className="text-xs text-danger-700">
          {state.error}
        </p>
      ) : null}
      <button type="submit" disabled={pending} className={buttonClass({ variant: "secondary", size: "sm" })}>
        {pending ? t("creating") : t("useTemplate")}
      </button>
    </form>
  );
}
