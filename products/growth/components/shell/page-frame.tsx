"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { BreadcrumbItem } from "@/packages/brand/react/Frame";
import type { NavPage } from "./nav/types";

/**
 * The shell works the trail and the tabs out from the address once (`GrowthShell`, `./rail.ts`), so a
 * page never repeats where it sits.
 */
export interface PageFrame {
  /** The page itself last. */
  crumbs: BreadcrumbItem[];
  /** Empty on a record, an editor or a row of one page. */
  tabs: Array<NavPage & { active: boolean }>;
  /** It names the tabs for a screen reader. */
  section: string | null;
  /** The page being shown, or the one just asked for while `opening`. */
  pathname: string;
  /** True from the press on a menu row, a tab or a settings link until the router moves to its page. */
  opening: boolean;
}

const PageFrameContext = createContext<PageFrame>({ crumbs: [], tabs: [], section: null, pathname: "/", opening: false });

export function PageFrameProvider({ value, children }: { value: PageFrame; children: ReactNode }) {
  return <PageFrameContext.Provider value={value}>{children}</PageFrameContext.Provider>;
}

export function usePageFrame(): PageFrame {
  return useContext(PageFrameContext);
}
