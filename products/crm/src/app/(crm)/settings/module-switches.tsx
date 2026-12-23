"use client";

import { toast } from "@brand/react/toast-store";
import { Switch } from "@brand/react/Choice";
import { useOptimistic, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useToastError } from "@/components/toasts";
import { cx } from "@/components/ui";
import type { OptionalModule } from "@/config/env";
import { setModuleSwitchAction } from "./actions";

type ModuleRow = { id: OptionalModule; on: boolean };

export function ModuleSwitches({ modules }: { modules: ReadonlyArray<ModuleRow> }) {
  const t = useTranslations("settings.workspace.modules");
  const tc = useTranslations("common");
  const tt = useTranslations("common.toast");
  const fail = useToastError();
  const [pending, startTransition] = useTransition();
  const [shown, flip] = useOptimistic(modules, (current, change: { id: OptionalModule; on: boolean }) =>
    current.map((m) => (m.id === change.id ? { ...m, on: change.on } : m)),
  );

  const toggle = async (id: OptionalModule, on: boolean) => {
    startTransition(async () => {
      flip({ id, on });
      try {
        const status = await setModuleSwitchAction(id, on);
        if (status.error) fail(tt("switchFailed"), new Error(status.error));
        else toast(tc("saved"), { tone: "success" });
      } catch (error) {
        fail(tt("switchFailed"), error);
      }
    });
  };

  return (
    <ul className="divide-y divide-border/60">
      {shown.map(({ id, on }) => (
        <li key={id} className="flex items-center gap-3 px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <span className={cx("text-sm font-semibold", on ? "text-foreground" : "text-muted-foreground")}>{t(`${id}.name`)}</span>
            <p className="mt-0.5 text-xs text-muted-foreground">{t(`${id}.line`)}</p>
          </div>
          <Switch
            checked={on}
            aria-label={t("toggle", { module: t(`${id}.name`) })}
            disabled={pending}
            onCheckedChange={() => void toggle(id, !on)}
          />
        </li>
      ))}
    </ul>
  );
}
