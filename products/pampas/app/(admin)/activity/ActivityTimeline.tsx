"use client";

import NextLink from "next/link";
import { Link } from "@/packages/brand/react/Link";
import { ReaderTimeline } from "@/packages/brand/react/ReaderTimeline";
import type { ActivityRow } from "@/lib/audit/feed";
import { activityActor, activityVerb } from "./activity-words";

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

export function ActivityTimeline({ rows }: { rows: ActivityRow[] }) {
  return (
    <ReaderTimeline
      order="descending"
      groupBy="day"
      events={rows.map((row) => {
        const actor = activityActor(row.actorLabel, row.actorName);
        const details = Object.entries(row.meta).map(([k, v]) => `${k}: ${v}`).join(" · ");
        const target = row.targetLabel === null ? null : row.targetHref ? (
          <Link asChild><NextLink href={row.targetHref}>{row.targetLabel}</NextLink></Link>
        ) : row.targetLabel;
        const what = activityVerb(row.action, row.meta);
        return {
          key: row.id,
          at: row.at,
          title: <>{actor.person || actor.machine ? capital(what) : `${actor.name} ${what}`}{target != null ? <>: {target}</> : null}</>,
          by: actor.person || actor.machine ? actor.name : undefined,
          machine: actor.machine,
          fold: details ? true : undefined,
          foldLabel: "Details",
          children: details ? <code className="break-all font-mono text-xs">{details}</code> : null,
        };
      })}
    />
  );
}
