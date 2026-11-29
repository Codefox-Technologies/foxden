"use client";

import type { ReactNode } from "react";
import { TabPanel, Tabs } from "@/packages/brand/react/Tabs";

/**
 * Settings, Notifications, as its two jobs (the suite's `Tabs`, in place): choosing what reaches you, a form with one
 * Save, and the list of what you watch, where each row acts at once. The tab you were on is remembered for the visit.
 */
export function NotificationTabs({ choices, watching, watched }: { choices: ReactNode; watching: ReactNode; watched: number }) {
  return (
    <Tabs
      label="Notifications"
      flush
      remember="library-settings-notifications"
      items={[
        { value: "choices", label: "What reaches you" },
        { value: "watching", label: "What you watch", count: watched || undefined },
      ]}
    >
      <TabPanel value="choices">{choices}</TabPanel>
      <TabPanel value="watching">{watching}</TabPanel>
    </Tabs>
  );
}
