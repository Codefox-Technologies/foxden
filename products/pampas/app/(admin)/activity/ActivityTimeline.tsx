"use client";

import { useSyncExternalStore } from "react";
import NextLink from "next/link";
import { Link } from "@/packages/brand/react/Link";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import type { ActivityRow } from "@/lib/audit/feed";
import { activityActor, activityVerb } from "./activity-words";

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const never = () => () => {};

/**
 * The feed in the reader's own time zone, the one the page head's times use:
 * the server paints UTC, the browser repaints in its zone once hydrated.
 */
export function ActivityTimeline({ rows }: { rows: ActivityRow[] }) {
  const zone = useSyncExternalStore(never, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => "UTC");
  return (
    <Timeline order="descending" groupBy="day" timeZone={zone}>
      {rows.map((row) => {
        const actor = activityActor(row.actorLabel, row.actorName);
        const details = Object.entries(row.meta).map(([k, v]) => `${k}: ${v}`).join(" · ");
        const target = row.targetLabel === null ? null : row.targetHref ? (
          <Link asChild><NextLink href={row.targetHref}>{row.targetLabel}</NextLink></Link>
        ) : row.targetLabel;
        const what = activityVerb(row.action, row.meta);
        return (
          <TimelineEvent
            key={row.id}
            at={row.at}
            title={<>{actor.person || actor.machine ? capital(what) : `${actor.name} ${what}`}{target != null ? <>: {target}</> : null}</>}
            by={actor.person || actor.machine ? actor.name : undefined}
            machine={actor.machine}
            fold={details ? true : undefined}
            foldLabel="Details"
          >
            {details ? <code className="break-all font-mono text-xs">{details}</code> : null}
          </TimelineEvent>
        );
      })}
    </Timeline>
  );
}
