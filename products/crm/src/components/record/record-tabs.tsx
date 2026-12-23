"use client";

import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { TabPanel, Tabs } from "@brand/react/Tabs";

/**
 * The first tab is open unless the address names another (`?tab=sales`). Every panel is drawn by the
 * server and only hidden; the address is replaced in place, which neither reloads the record nor adds a
 * Back step.
 */
export function RecordTabs({ tabs }: { tabs: { slug: string; name: string; content: ReactNode }[] }) {
  const params = useSearchParams();
  const active = tabs.find((tab) => tab.slug === params.get("tab")) ?? tabs[0];
  const open = (slug: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", slug);
    window.history.replaceState(window.history.state, "", url);
  };
  return (
    <Tabs id="record" label="Card tabs" variant="pills" value={active?.slug} onValueChange={open} items={tabs.map((tab) => ({ value: tab.slug, label: tab.name }))} className="space-y-4">
      {tabs.map((tab) => (
        <TabPanel key={tab.slug} value={tab.slug} className="space-y-4">
          {tab.content}
        </TabPanel>
      ))}
    </Tabs>
  );
}
