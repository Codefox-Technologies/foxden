"use client";

import { useOptimistic, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Bell, BellOff } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { buttonClass } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";
import { setNotificationRuleAction } from "@/app/(crm)/notification-rule-actions";
import { AUDIENCES, type NotificationRule, type NotificationRuleChange } from "@/modules/notifications/events";

/**
 * The bell beside an automatic behaviour, for admins (the configuration plan's
 * Day 4 PR 4): who hears of it and whether it happens at all, where it shows,
 * rather than in Settings. One dialog for the rules of one place (the Leads
 * list holds the new-lead pop-ups and the outreach moves, Tasks the missed-call
 * rescue, Partnership Leads its own pop-up). Each change saves at once and
 * shows at once; a refusal puts it back with a message.
 */
export function NotificationRuleBell({ rules, title }: { rules: readonly NotificationRule[]; title: string }) {
  const t = useTranslations("notificationRules");
  const [, start] = useTransition();
  const [shown, setShown] = useOptimistic(rules);
  const quiet = shown.every((r) => !r.enabled || r.audience === "nobody");
  const change = (rule: NotificationRule, patch: Omit<NotificationRuleChange, "event">) =>
    start(async () => {
      setShown((now) => now.map((r) => (r.event === rule.event ? { ...r, ...patch } as NotificationRule : r)));
      const result = await setNotificationRuleAction({ event: rule.event, ...patch }).catch((error: unknown) => ({ error: String(error) }));
      if (result.error) toast(t("failed", { what: t(`events.${rule.event}.title`) }), { tone: "danger", description: result.error });
    });
  const Icon = quiet ? BellOff : Bell;
  return (
    <Dialog>
      <DialogTrigger className={buttonClass({ variant: "ghost", size: "xs" })} aria-label={title} title={title}>
        <Icon className="size-3.5" aria-hidden />
        {title}
      </DialogTrigger>
      <DialogContent closeLabel={t("close")}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{t("hint")}</DialogDescription>
        <ul className="mt-4 divide-y divide-border">
          {shown.map((rule) => (
            <li key={rule.event} className="flex flex-col gap-2 py-3">
              <label className="flex items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-1 size-4"
                  checked={rule.enabled}
                  onChange={(event) => change(rule, { enabled: event.currentTarget.checked })}
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{t(`events.${rule.event}.title`)}</span>
                  <span className="block text-xs text-muted-foreground">{t(`events.${rule.event}.hint`)}</span>
                </span>
              </label>
              {rule.event !== "outreach_move" ? (
                <div className="flex flex-wrap items-center gap-2 pl-6.5 text-xs text-muted-foreground">
                  <span>{t("who")}</span>
                  <select
                    className="fx-select fx-input-sm w-auto"
                    value={rule.audience}
                    disabled={!rule.enabled}
                    aria-label={t("whoLabel", { what: t(`events.${rule.event}.title`) })}
                    onChange={(event) => change(rule, { audience: event.currentTarget.value })}
                  >
                    {AUDIENCES.map((a) => (
                      <option key={a} value={a}>
                        {t(`audiences.${a}`)}
                      </option>
                    ))}
                  </select>
                  {rule.event === "missed_call" ? (
                    <>
                      <span>{t("windowDays")}</span>
                      <input
                        type="number"
                        min={1}
                        max={90}
                        className="fx-input fx-input-sm w-16"
                        defaultValue={rule.windowDays}
                        disabled={!rule.enabled}
                        aria-label={t("windowDaysLabel")}
                        onBlur={(event) => {
                          const value = Number(event.currentTarget.value);
                          if (value !== rule.windowDays) change(rule, { windowDays: value });
                        }}
                      />
                      <span>{t("escalateAt")}</span>
                      <input
                        type="number"
                        min={2}
                        max={20}
                        className="fx-input fx-input-sm w-16"
                        defaultValue={rule.escalateAt}
                        disabled={!rule.enabled}
                        aria-label={t("escalateAtLabel")}
                        onBlur={(event) => {
                          const value = Number(event.currentTarget.value);
                          if (value !== rule.escalateAt) change(rule, { escalateAt: value });
                        }}
                      />
                    </>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
