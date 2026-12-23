"use client";

import { useRef, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Eye, Pencil, Zap } from "lucide-react";
import { useActionState, useCloseDialogOnSuccess } from "@/components/toasts";
import { Switch } from "@brand/react/Choice";
import { Badge, Button, Td, cx } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { deleteRuleAction, toggleRuleAction, updateRuleAction, type RuleEditState } from "../actions";
import { RuleFields, type BrandOption } from "./rule-fields";
import { DateReminderForm } from "./date-reminder-form";
import { RoutingForm } from "./routing-form";
import type { DateReminder } from "@/modules/automations/date-reminder";
import type { DealDateField } from "@/modules/deals/date-rules";
import type { RoutingRule } from "@/modules/automations/routing";
import { guardSubmit, useConfirm } from "@brand/react/Dialog";

interface RuleData {
  id: string;
  name: string;
  trigger: string;
  brandId: string | null;
  brandName: string | null;
  conditions: string;
  actions: string;
  enabled: boolean;
  /** Why it does nothing on this instance, or null. */
  inactive?: string | null;
  /** Why some of its actions do nothing here while the rest run, or null. */
  stepsOff?: string | null;
}

export function RuleRow({
  rule,
  brands,
  triggers,
  isAdmin,
  routing,
  reminder,
  dates,
  people,
  channels,
}: {
  rule: RuleData;
  brands: BrandOption[];
  triggers: readonly string[];
  isAdmin: boolean;
  /** A rule that only routes new leads: shown in the routing form, not as JSON. */
  routing?: RoutingRule | null;
  reminder?: DateReminder | null;
  dates: DealDateField[];
  people: Array<{ id: string; name: string }>;
  channels: Array<{ value: string; label: string }>;
}) {
  const t = useTranslations("settings.rules");
  const tc = useTranslations("common");
  const [toggling, startToggle] = useTransition();

  return (
    <tr>
      <Td className="w-24">
        {rule.inactive ? (
          <Badge tone="neutral">{t("inactive")}</Badge>
        ) : isAdmin ? (
          <Switch
            checked={rule.enabled}
            disabled={toggling}
            title={rule.enabled ? t("disableRule") : t("enableRule")}
            aria-label={rule.enabled ? t("disableRule") : t("enableRule")}
            onCheckedChange={(next) => startToggle(() => toggleRuleAction(rule.id, next))}
          />
        ) : (
          <Badge tone={rule.enabled ? "good" : "neutral"}>{rule.enabled ? tc("enabled") : tc("disabled")}</Badge>
        )}
      </Td>
      <Td className="fx-cell-primary">
        <span className="flex min-w-0 items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
            <Zap className="size-4" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className={cx("block font-medium sm:truncate", rule.enabled && !rule.inactive ? "text-foreground" : "text-muted-foreground")}>{rule.name}</span>
            <span className="fx-cell-sub max-sm:hidden">
              <code className="font-mono text-[11px]">{rule.trigger}</code> · {rule.brandName ?? t("allBrands")}
            </span>
            {rule.inactive ?? rule.stepsOff ? <span className="fx-cell-sub block whitespace-normal">{rule.inactive ?? rule.stepsOff}</span> : null}
          </span>
        </span>
      </Td>
      {/* Not text-right: the dialog inherits the cell's alignment. */}
      <Td className="fx-cell-end">
        <div className="flex justify-end">
          <Popup
            icon={isAdmin ? <Pencil className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
            label={isAdmin ? tc("edit") : t("view")}
            title={rule.name}
            description={routing ? t("routing.description") : reminder ? t("reminder.description") : t(isAdmin ? "editHint" : "viewHint")}
            dialogSize="lg"
          >
            {routing ? <RoutingForm rule={routing} people={people} channels={channels} readOnly={!isAdmin} /> : reminder ? <DateReminderForm rule={reminder} dates={dates} readOnly={!isAdmin} /> : <RuleEditForm rule={rule} brands={brands} triggers={triggers} isAdmin={isAdmin} />}
          </Popup>
        </div>
      </Td>
    </tr>
  );
}

function RuleEditForm({
  rule,
  brands,
  triggers,
  isAdmin,
}: {
  rule: RuleData;
  brands: BrandOption[];
  triggers: readonly string[];
  isAdmin: boolean;
}) {
  const t = useTranslations("settings.rules");
  const tc = useTranslations("common");
  const confirm = useConfirm();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<RuleEditState, FormData>(updateRuleAction, {});
  const toastWords = useTranslations("common.toast");
  useCloseDialogOnSuccess(formRef, pending, state.error, toastWords("ruleSaved"));

  return (
    <form ref={formRef} action={action} className="space-y-4">
      <input type="hidden" name="ruleId" value={rule.id} />
      <RuleFields
        brands={brands}
        triggers={triggers}
        readOnly={!isAdmin}
        defaults={{
          name: rule.name,
          trigger: rule.trigger,
          brandId: rule.brandId,
          conditions: rule.conditions,
          actions: rule.actions,
        }}
      />
      {isAdmin ? (
        <ModalFooter
          label={t("saveRule")}
          pending={pending}
          error={state.error}
          extra={
            <Button
              type="submit"
              formAction={deleteRuleAction}
              formNoValidate
              variant="danger"
              size="sm"
              onClick={guardSubmit(confirm, {
                title: "Delete this automation rule?",
                message: "This cannot be undone.",
                confirmLabel: tc("delete"),
              })}
            >
              {tc("delete")}
            </Button>
          }
        />
      ) : null}
    </form>
  );
}
