"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { Icon } from "@/packages/brand/react/icons";
import { RowActions } from "@/packages/brand/react/RowActions";

export function KeepOnlyActions({ version, keep }: { version: string; keep: () => Promise<ActionState> }) {
  return <RowActions label={`Actions for version ${version}`} actions={[{ label: `Keep only ${version}`, icon: <Icon name="check" />, run: keep, done: `A draft with version ${version} alone. It changes nothing until you publish it.` }]} />;
}
