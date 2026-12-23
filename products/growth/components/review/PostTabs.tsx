"use client";

import { useState, type ReactNode } from "react";
import { Segmented } from "@/packages/brand/react/Filter";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import type { NetworkId } from "@/lib/social/networks/types";

export function PostTabs({ tabs }: { tabs: ReadonlyArray<{ key: string; network: NetworkId; label: string; node: ReactNode }> }) {
  const [on, setOn] = useState(tabs[0]?.key ?? "");
  if (!tabs.length) return null;
  const shown = tabs.find((t) => t.key === on) ?? tabs[0]!;
  return (
    <div className="growth-review-post">
      {tabs.length > 1 ? (
        <Segmented
          label="Network"
          size="sm"
          value={shown.key}
          onValueChange={setOn}
          options={tabs.map((t) => ({ value: t.key, label: t.label, icon: <NetworkMark channel={t.network} size="sm" /> }))}
        />
      ) : null}
      <div className="growth-review-post-stage">{shown.node}</div>
    </div>
  );
}
