"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { ModalFooter } from "@/components/modal";
import { createRuleAction, type RuleEditState } from "../actions";
import { RuleFields, type BrandOption, type RuleDefaults } from "./rule-fields";

/**
 * The New rule dialog's form: what a rule can watch for and do, then its
 * fields. It closes once the rule is created; the list under it shows it.
 */
export function NewRule({
  brands,
  triggers,
  help,
  defaults,
}: {
  brands: BrandOption[];
  triggers: readonly string[];
  /** The triggers and actions a rule can use, read above the fields. */
  help: string;
  /** A rule to start from: lead routing, from the New lead form (PROC-10). */
  defaults?: RuleDefaults;
}) {
  const [state, action, pending] = useActionState<RuleEditState, FormData>(createRuleAction, {});
  const formRef = useRef<HTMLFormElement>(null);
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("ruleSaved"));

  return (
    <form ref={formRef} action={action} className="space-y-4">
      <p className="text-xs leading-relaxed text-muted-foreground">{help}</p>
      <RuleFields brands={brands} triggers={triggers} defaults={defaults} />
      <ModalFooter label="Create rule" pending={pending} error={state.error} />
    </form>
  );
}
