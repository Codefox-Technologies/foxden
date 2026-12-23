"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { guardSubmit, useConfirm } from "@brand/react/Dialog";
import { Button, Field, Input, Select } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { createRuleAction, deleteRuleAction, updateRuleAction, type RuleEditState } from "../actions";
import type { DateReminder } from "@/modules/automations/date-reminder";
import type { DealDateField } from "@/modules/deals/date-rules";

/** Writes the same rule the JSON editor and save_automation write. */
export function DateReminderForm({ rule, dates, readOnly = false }: { rule?: DateReminder; dates: DealDateField[]; readOnly?: boolean }) {
  const t = useTranslations("settings.rules.reminder");
  const tc = useTranslations("common");
  const toastWords = useTranslations("common.toast");
  const confirm = useConfirm();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<RuleEditState, FormData>(rule ? updateRuleAction : createRuleAction, {});
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("ruleSaved"));
  const [dateField, setDateField] = useState(rule?.dateField ?? dates[0]!.key);
  const [days, setDays] = useState(String(rule?.daysAway ?? 30));
  const [how, setHow] = useState(rule?.how ?? "task");
  const [text, setText] = useState(rule?.text ?? "");
  const on = dates.find((d) => d.key === dateField)?.on;
  const act = how === "task" ? { type: "create_task", title: text.trim(), toOwner: true } : { type: "notify", message: text.trim(), audience: "owner" };

  return (
    <form ref={formRef} action={action} className="space-y-4">
      {rule ? <input type="hidden" name="ruleId" value={rule.id} /> : null}
      <input type="hidden" name="trigger" value="deal_date_near" />
      <input type="hidden" name="brandId" value={rule?.brandId ?? ""} />
      <input type="hidden" name="conditions" value={JSON.stringify({ dateField, daysAway: Number(days) })} />
      <input type="hidden" name="actions" value={JSON.stringify([act])} />
      <fieldset disabled={readOnly} className="space-y-4">
        <Field label={t("name")}>
          <Input name="name" required maxLength={120} defaultValue={rule?.name ?? t("defaultName")} data-autofocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("date")} hint={on ? t(`on.${on}`) : undefined}>
            <Select value={dateField} onChange={(e) => setDateField(e.target.value)}>
              {/* A field archived since is still what this rule names. */}
              {dates.some((d) => d.key === dateField) ? null : <option value={dateField}>{dateField}</option>}
              {dates.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("days")}>
            <Input type="number" min={0} max={730} step={1} required value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
        </div>
        <Field label={t("how")}>
          <Select value={how} onChange={(e) => setHow(e.target.value as typeof how)}>
            <option value="task">{t("task")}</option>
            <option value="notice">{t("notice")}</option>
          </Select>
        </Field>
        <Field label={t(how === "task" ? "taskTitle" : "message")} hint={t("textHint")}>
          <Input required maxLength={200} value={text} placeholder={t("placeholder")} onChange={(e) => setText(e.target.value)} />
        </Field>
      </fieldset>
      {readOnly ? null : (
        <ModalFooter
          label={t("save")}
          pending={pending}
          error={state.error}
          extra={
            rule ? (
              <Button
                type="submit"
                formAction={deleteRuleAction}
                formNoValidate
                variant="danger"
                size="sm"
                onClick={guardSubmit(confirm, { title: t("deleteTitle"), message: t("deleteMessage"), confirmLabel: tc("delete") })}
              >
                {tc("delete")}
              </Button>
            ) : undefined
          }
        />
      )}
    </form>
  );
}
