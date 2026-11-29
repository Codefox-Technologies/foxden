"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { Switch } from "@/packages/brand/react/Choice";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast } from "@/packages/brand/react/Toaster";
import { orToast } from "@/components/settings/saved";

/**
 * One setting that is on or off, saved the moment it is flipped (Settings, Ask and Search): the suite's `Switch` with
 * its sentence beside it, the action's own notice as a toast, and the switch put back where the server refuses.
 * `ask` is what turning it ON asks first, for a switch whose on has a consequence a person should read (what Search
 * sends); turning off never asks. The action reads `on` as a checkbox would post it.
 */
export function SettingSwitch({ action, on, label, description, ask, failed }: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  on: boolean;
  label: ReactNode;
  description?: ReactNode;
  ask?: { title: string; message: string; confirmLabel: string };
  /** The toast's title when the save is refused or throws ("Could not change whether people can ask."). */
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
        setValue(next);
        start(async () => {
          const form = new FormData();
          if (next) form.set("on", "on");
          // A refusal and a throw (offline, a 500) both put the switch back and say what failed.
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
