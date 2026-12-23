"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { RecordLoadingPlan } from "@/components/record/layout";
import type { OverviewLayout } from "@/modules/settings/overview-cards";
import type { RecordObject } from "@/modules/settings/record-cards";

/**
 * Worked out once per request by the CRM's layout, so a loading screen needs no query of its own. Null
 * outside it (a test), where the skeletons draw the defaults.
 */
export type WorkspaceLayouts = { record: Record<RecordObject, RecordLoadingPlan>; overview: OverviewLayout };

const Layouts = createContext<WorkspaceLayouts | null>(null);

export function WorkspaceLayoutsProvider({ value, children }: { value: WorkspaceLayouts; children: ReactNode }) {
  return <Layouts.Provider value={value}>{children}</Layouts.Provider>;
}

export const useWorkspaceLayouts = () => useContext(Layouts);
