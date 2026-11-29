"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { RecordLoadingPlan } from "@/components/record/layout";
import type { OverviewLayout } from "@/modules/settings/overview-cards";
import type { RecordObject } from "@/modules/settings/record-cards";

/**
 * The layouts a skeleton has to follow (Corwin): each record page's
 * cards as the team set them, and the signed-in person's Overview. The CRM's
 * layout works them out from what it reads once per request and hands them
 * down here, so a loading screen draws the page this team and this person see
 * without a query of its own. Null outside the CRM's layout (a test), where
 * the skeletons draw the defaults.
 */
export type WorkspaceLayouts = { record: Record<RecordObject, RecordLoadingPlan>; overview: OverviewLayout };

const Layouts = createContext<WorkspaceLayouts | null>(null);

export function WorkspaceLayoutsProvider({ value, children }: { value: WorkspaceLayouts; children: ReactNode }) {
  return <Layouts.Provider value={value}>{children}</Layouts.Provider>;
}

export const useWorkspaceLayouts = () => useContext(Layouts);
