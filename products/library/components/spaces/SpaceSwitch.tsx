"use client";

import type { ReactNode } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { setAiWritesAction } from "@/app/(app)/actions";
import { setRoomsMayShowAction } from "@/app/(app)/rooms/actions";
import { setSpaceBrainAction } from "@/components/brain/brain-actions";
import { SettingSwitch } from "@/components/settings/SettingSwitch";
import { setOutsideSharingAction } from "@/components/shares/actions";
import { setOfferOrganisationTemplatesAction } from "@/components/templates/actions";
import { setAskReadsAction } from "./ask-reads-actions";
import { setSpaceHybridAction } from "./hybrid-search-actions";

type FormAction = (prev: ActionState, form: FormData) => Promise<ActionState>;
const on = (form: FormData) => form.get("on") === "on";

/** Each on-or-off setting of a space, and the action that saves it. Every action checks who may, server side. */
const ACTIONS = {
  outside: setOutsideSharingAction,
  ai: setAiWritesAction,
  ask: setAskReadsAction,
  search: setSpaceHybridAction,
  brain: setSpaceBrainAction,
  rooms: ((_prev, form) => setRoomsMayShowAction(String(form.get("spaceId")), on(form))) satisfies FormAction,
  templates: ((_prev, form) => setOfferOrganisationTemplatesAction(String(form.get("spaceId")), on(form))) satisfies FormAction,
} as const;

/**
 * One on-or-off setting of a space (its People and settings), saved the moment it is flipped: Settings' own switch
 * (`SettingSwitch`), so a space's settings read and behave as the app's do. No Save beside it; the action's notice is
 * the confirmation, and a refusal puts the switch back and says why. `capability` names the part for the brain's.
 */
export function SpaceSwitch({ setting, spaceId, capability, on: value, label, description, failed }: {
  setting: keyof typeof ACTIONS;
  spaceId: string;
  capability?: string;
  on: boolean;
  label: ReactNode;
  description?: ReactNode;
  /** The toast's title when the save is refused or throws. */
  failed: string;
}) {
  const save: FormAction = (prev, form) => {
    form.set("spaceId", spaceId);
    if (capability) form.set("capability", capability);
    return ACTIONS[setting](prev, form);
  };
  return <SettingSwitch action={save} on={value} label={label} description={description} failed={failed} />;
}
