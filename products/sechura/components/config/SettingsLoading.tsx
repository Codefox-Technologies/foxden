"use client";

import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { SettingsPage, useSettingsLabel } from "./SettingsPage";

export function SettingsLoading() {
  return <SettingsPage title={useSettingsLabel()}><Loading><div className="sx-cfg-page"><SkeletonCard lines={3} /><SkeletonCard lines={5} /></div></Loading></SettingsPage>;
}
