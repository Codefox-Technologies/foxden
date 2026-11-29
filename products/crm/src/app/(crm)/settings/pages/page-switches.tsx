"use client";

import { toast } from "@brand/react/toast-store";
import { useToastError } from "@/components/toasts";
import { useOptimistic, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";
import { Switch } from "@brand/react/Choice";
import { Badge, cx } from "@/components/ui";
import { setCopilotSwitchAction } from "./actions";
import { SettingsSection } from "../components";

/**
 * The CRM Copilot's switch, which saves the moment it is flipped and says
 * "Saved" (or the refusal) beside it. The pages' own switches were here until
 * a page is hidden for the team from the sidebar now.
 */
export function PageSwitches({
  copilot,
}: {
  /**
   * The CRM Copilot: the `copilot` setting, and why the switch is locked, if it
   * is: its module is off on the server, or there is no AI (Admin not connected).
   */
  copilot: { on: boolean; locked: "server" | "noAi" | null };
}) {
  const t = useTranslations("pageSwitches");
  const tc = useTranslations("common");
  const [pending, startTransition] = useTransition();
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  const [copilotOn, flipCopilot] = useOptimistic(copilot.on, (_current, on: boolean) => on);
  // Optimistic: a refusal or a throw puts the switch back when the transition ends, and says so.
  const toggleCopilot = (on: boolean) =>
    startTransition(async () => {
      flipCopilot(on);
      try {
        const status = await setCopilotSwitchAction(on);
        if (status.error) fail(tt("switchFailed"), new Error(status.error));
        else toast(tc("saved"), { tone: "success" });
      } catch (error) {
        fail(tt("switchFailed"), error);
      }
    });

  return (
    <SettingsSection
      title={t("listTitle")}
      description={t("hint")}
      flush
    >
      <ul className="divide-y divide-border/60">
        {/* Not a page: a panel on every page, and one more thing people see. */}
        <li className="flex items-center gap-3 px-5 py-3.5">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
            <Sparkles className="size-4" aria-hidden />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cx("text-sm font-semibold", copilotOn && !copilot.locked ? "text-foreground" : "text-muted-foreground")}>
                {t("copilot.name")}
              </span>
              {copilot.locked ? <Badge tone="neutral">{t(copilot.locked === "noAi" ? "lockedNoAi" : "locked")}</Badge> : null}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("copilot.line")}</p>
          </div>
          <Switch
            checked={copilotOn && !copilot.locked}
            aria-label={t("toggle", { page: t("copilot.name") })}
            disabled={copilot.locked !== null || pending}
            onCheckedChange={() => toggleCopilot(!copilotOn)}
          />
        </li>
      </ul>
    </SettingsSection>
  );
}
