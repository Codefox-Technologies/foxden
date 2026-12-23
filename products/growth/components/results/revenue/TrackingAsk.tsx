import type { ComponentProps } from "react";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { HOLD_WHO } from "@/lib/outward/words";

export function TrackingAsk({ asks, askedBy, askedAt, changes, note, release }: { asks: string; askedBy: { name: string; agent: boolean } | null; askedAt: Date; changes: string[]; note: string | null; release: ComponentProps<typeof ReleaseCard>["release"] }) {
  return (
    <ReleaseCard by={askedBy} at={askedAt} note={note} asks={asks} release={release} waitingFor={`${HOLD_WHO.managers}.`}>
      <ul className="growth-stack-tight">
        {changes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </ReleaseCard>
  );
}
