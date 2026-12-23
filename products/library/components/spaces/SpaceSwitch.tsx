"use client";

import type { ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { setAiReadsAction, setAiWritesAction } from "@/app/(app)/actions";
import { setRoomsMayShowAction } from "@/app/(app)/rooms/actions";
import { SettingSwitch } from "@/components/settings/SettingSwitch";
import { setOutsideSharingAction } from "@/components/shares/actions";

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;
const on = (form: FormData) => form.get("on") === "on";

const ACTIONS = {
  outside: setOutsideSharingAction,
  ai: setAiWritesAction,
  aiReads: setAiReadsAction,
  rooms: ((_prev, form) => setRoomsMayShowAction(String(form.get("spaceId")), on(form))) satisfies FormAction,
} as const;

export function SpaceSwitch({ setting, spaceId, on: value, label, description, failed }: {
  setting: keyof typeof ACTIONS;
  spaceId: string;
  on: boolean;
  label: ReactNode;
  description?: ReactNode;
  failed: string;
}) {
  const save: FormAction = (prev, form) => {
    form.set("spaceId", spaceId);
    return ACTIONS[setting](prev, form);
  };
  return <SettingSwitch action={save} on={value} label={label} description={description} failed={failed} />;
}
