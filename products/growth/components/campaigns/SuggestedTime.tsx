"use client";

import { useEffect, useState } from "react";
import { clockTime } from "@codefox/shared/format";
import { Button } from "@/packages/brand/react/controls";
import { LocalTime } from "@/packages/brand/react/LocalTime";

/**
 * It sets nothing until a person picks it, and says nothing when there is too little to go on. Worked
 * out in the browser, so the hours are the reader's own.
 */
export interface SuggestionEvidence {
  /** How many of the last sent campaigns the opens are from. */
  emails: number;
  /** When each reader's first open was recorded, in seconds since 1970. */
  opens: number[];
  /** When everything else already set to go out in the coming week goes (ISO). */
  busy: string[];
}

const MIN_OPENS = 20;

/** A wall time "YYYY-MM-DDTHH:MM" on this device's clock. */
function wall(d: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

export function suggest(evidence: SuggestionEvidence, now: Date): { at: Date; hour: number; free: boolean } | null {
  if (evidence.emails < 2 || evidence.opens.length < MIN_OPENS) return null;
  const hours = new Array<number>(24).fill(0);
  for (const t of evidence.opens) hours[new Date(t * 1000).getHours()]! += 1;
  const top = Math.max(...hours);
  // Only an hour that stands alone at the top is "more than in any other".
  if (hours.filter((n) => n === top).length !== 1) return null;
  const hour = hours.indexOf(top);
  const busy = new Set(evidence.busy.map((iso) => dayOf(new Date(iso))));
  for (let i = 1; i <= 7; i++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, hour, 0, 0, 0);
    if (!busy.has(dayOf(at))) return { at, hour, free: true };
  }
  return { at: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, 0, 0, 0), hour, free: false };
}

export function SuggestedTime({ evidence, onUse }: { evidence: SuggestionEvidence; onUse: (wallTime: string) => void }) {
  const [found, setFound] = useState<ReturnType<typeof suggest>>(null);
  useEffect(() => setFound(suggest(evidence, new Date())), [evidence]);
  if (!found) return null;
  const from = new Date(found.at);
  const to = new Date(found.at.getTime() + 3_600_000);
  return (
    <div className="growth-suggest">
      <p className="growth-suggest-words">
        <span>
          Suggested: <b><LocalTime at={found.at} /></b>
        </span>
        <span className="growth-muted">
          More of the opens recorded for your last {evidence.emails} emails came between {clockTime(from)} and {clockTime(to)} than in any other hour
          {found.free ? ", and nothing else goes out that day" : ""}.
        </span>
      </p>
      <Button type="button" size="sm" variant="ghost" onClick={() => onUse(wall(found.at))}>
        Use this time
      </Button>
    </div>
  );
}
