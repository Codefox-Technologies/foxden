"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Tabs } from "@/packages/brand/react/Tabs";

/**
 * A space's People and settings as tabs (SpaceSettingsFrame.tsx), each with an address of its own, so a link or a
 * notice lands on the part it means. The den library's `Tabs` as a strip of links, as Settings wears: on a phone the
 * strip scrolls within itself and brings the tab you are on into view.
 *
 * The page used to be one long screen whose parts were anchors (`/s/<slug>/settings#space-ai`). An old anchor still
 * lands: `anchors` says which tab each lives on now, and a hash that belongs to another tab moves there, keeping the
 * hash so the part is scrolled to.
 */
export function SpaceSettingsTabs({ tabs, current, anchors }: { tabs: ReadonlyArray<{ id: string; href: string; label: string }>; current: string; /** Each old anchor's tab, by id. */ anchors: Readonly<Record<string, string>> }) {
  const router = useRouter();
  useEffect(() => {
    const id = window.location.hash.slice(1);
    const tab = id ? anchors[id] : undefined;
    const target = tab && tab !== current ? tabs.find((t) => t.id === tab) : undefined;
    if (target) router.replace(`${target.href}#${id}`);
  }, [anchors, current, router, tabs]);
  return <Tabs label="People and settings" className="lib-tabs-kit" value={current} items={tabs.map((t) => ({ value: t.id, label: t.label, href: t.href }))} onNavigate={(href) => router.push(href)} />;
}
