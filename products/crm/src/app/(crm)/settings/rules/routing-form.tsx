"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { guardSubmit, useConfirm } from "@brand/react/Dialog";
import { Button, Field, Input, Select } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { createRuleAction, deleteRuleAction, updateRuleAction, type RuleEditState } from "../actions";
import type { RoutingRule } from "@/modules/automations/routing";

/**
 * Lead routing as a plain form (K5): who gets the new leads nobody
 * owns (turns among chosen people, or one person), and from which channels.
 * It writes the same rule the JSON editor and create_automation write: a
 * lead_created rule with one assign_owner action and `sources`.
 */
export function RoutingForm({
  rule,
  people,
  channels,
  readOnly = false,
}: {
  rule?: RoutingRule;
  people: Array<{ id: string; name: string }>;
  channels: Array<{ value: string; label: string }>;
  /** A member sees how leads are routed, and changes nothing. */
  readOnly?: boolean;
}) {
  const t = useTranslations("settings.rules.routing");
  const tc = useTranslations("common");
  const confirm = useConfirm();
  const [state, action, pending] = useActionState<RuleEditState, FormData>(rule ? updateRuleAction : createRuleAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("ruleSaved"));
  const [mode, setMode] = useState(rule?.mode ?? "round_robin");
  const [among, setAmong] = useState(new Set(rule?.userIds ?? []));
  const [person, setPerson] = useState(rule?.userId ?? "");
  const [sources, setSources] = useState(new Set(rule?.sources ?? []));
  const toggle = (set: Set<string>, value: string) => {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  };
  const assign = mode === "fixed" ? { type: "assign_owner", mode, userId: person } : { type: "assign_owner", mode, ...(among.size ? { userIds: [...among] } : {}) };

  return (
    <form ref={formRef} action={action} className="space-y-4">
      {rule ? <input type="hidden" name="ruleId" value={rule.id} /> : null}
      <input type="hidden" name="trigger" value="lead_created" />
      <input type="hidden" name="brandId" value={rule?.brandId ?? ""} />
      <input type="hidden" name="conditions" value={JSON.stringify(sources.size ? { sources: [...sources] } : {})} />
      <input type="hidden" name="actions" value={JSON.stringify([assign])} />
      <fieldset disabled={readOnly} className="space-y-4">
      <Field label={t("name")}>
        <Input name="name" required maxLength={120} defaultValue={rule?.name ?? t("defaultName")} data-autofocus />
      </Field>
      <Field label={t("who")} hint={t("whoHint")}>
        <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="round_robin">{t("turns")}</option>
          <option value="fixed">{t("one")}</option>
        </Select>
      </Field>
      {mode === "fixed" ? (
        <Field label={t("person")}>
          <Select value={person} onChange={(e) => setPerson(e.target.value)} required>
            <option value="">{t("pick")}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("among")}</legend>
          <p className="text-xs text-muted-foreground">{t("amongHint")}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {people.map((p) => (
              <label key={p.id} className="inline-flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={among.has(p.id)} onChange={() => setAmong(toggle(among, p.id))} />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("from")}</legend>
        <p className="text-xs text-muted-foreground">{t("fromHint")}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {channels.map((c) => (
            <label key={c.value} className="inline-flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={sources.has(c.value)} onChange={() => setSources(toggle(sources, c.value))} />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>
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
