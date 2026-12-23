"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { Switch } from "@/packages/brand/react/Choice";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { orToast } from "@/components/settings/saved";

/**
 * Saved the moment it is flipped, and put back where the server refuses. `ask` is what turning it on asks
 * first, `askOff` turning it off. The action reads `on` as a checkbox would post it.
 */
export function SettingSwitch({ action, on, label, description, ask, askOff, failed }: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  on: boolean;
  label: ReactNode;
  description?: ReactNode;
  ask?: { title: string; message: string; confirmLabel: string };
  askOff?: { title: string; message: string; confirmLabel: string; tone: "primary" | "danger" };
  failed: string;
}) {
  const confirm = useConfirm();
  const [value, setValue] = useState(on);
  const [pending, start] = useTransition();
  useEffect(() => setValue(on), [on]);
  return (
    <Switch
      name="on"
      checked={value}
      label={label}
      description={description}
      labelPosition="left"
      aria-busy={pending || undefined}
      onCheckedChange={async (next) => {
        if (next && ask && !(await confirm({ ...ask, tone: "primary" }))) return;
        if (!next && askOff && !(await confirm(askOff))) return;
        setValue(next);
        start(async () => {
          const form = new FormData();
          if (next) form.set("on", "on");
          await orToast(failed, async () => {
            const result = await action({}, form);
            if (result.error) throw new Error(result.error);
            if (result.notice) toast(result.notice, { tone: "success" });
          }, () => setValue(!next));
        });
      }}
    />
  );
}
