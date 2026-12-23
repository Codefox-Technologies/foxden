"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { RowAction } from "@/packages/brand/react/RowActions";
import { Timeline, TimelineEvent } from "@/packages/brand/react/Timeline";
import { isRedirect } from "@/packages/brand/react/toast-store";

export interface PlanTimelineEvent {
  key: string;
  /** An instant, a calendar day (`YYYY-MM-DD`), or null for one with no day yet. */
  at: string | null;
  /** The last day of a span (a plan's days). */
  until?: string | null;
  title: ReactNode;
  children?: ReactNode;
  tone?: "neutral" | "success" | "danger";
  by?: string;
  /** A destructive one (tone "danger") takes the thing off the plan: the event leaves while it is saved. */
  actions?: readonly RowAction[];
  actionsLabel?: string;
}

/** The suite's refusal (`{ error }`), so the thing stays. */
const refused = (result: unknown) => Boolean(result && typeof result === "object" && "error" in result && (result as { error?: unknown }).error);

const never = () => () => {};
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const serverZone = () => "UTC";

/**
 * Instants are drawn in the reader's zone, handed over after hydration (UTC on the server); calendar
 * days (`days`) stay in UTC and never slip a day. The events come as data: a TimelineEvent drawn on the
 * server reaches a client part already rendered, and the Timeline could not read it.
 */
export function PlanTimeline({ events, now, days = false, undated, label, empty }: { events: readonly PlanTimelineEvent[]; now: string; days?: boolean; undated: string; label: string; empty?: ReactNode }) {
  const reader = useSyncExternalStore(never, deviceZone, serverZone);
  const zone = days ? "UTC" : reader;
  // Each returns at once if the removal is refused. A key the page no longer draws is forgotten, so a
  // thing added back later is whole.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const here = events.map((e) => e.key).join("\n");
  useEffect(() => {
    const keys = new Set(here.split("\n"));
    setLeaving((was) => ([...was].every((k) => keys.has(k)) ? was : new Set([...was].filter((k) => keys.has(k)))));
  }, [here]);
  const mark = (key: string, on: boolean) => setLeaving((was) => {
    const next = new Set(was);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });
  const leaves = (key: string, actions: readonly RowAction[] | undefined) =>
    actions?.map((a) =>
      "run" in a && a.tone === "danger"
        ? {
            ...a,
            run: async () => {
              mark(key, true);
              try {
                const result = await a.run();
                if (refused(result)) mark(key, false);
                return result;
              } catch (err) {
                // A removal that answers by going somewhere has gone; anything else leaves the thing where it was.
                if (!isRedirect(err)) mark(key, false);
                throw err;
              }
            },
          }
        : a,
    );
  return (
    <Timeline aria-label={label} groupBy="month" timeFormat="date" timeZone={zone} now={{ at: now, label: "Today" }} empty={empty}>
      {events.map((e) => (
        <TimelineEvent key={e.key} at={e.at} until={e.until} undated={undated} title={e.title} tone={e.tone} by={e.by} actions={leaves(e.key, e.actions)} actionsLabel={e.actionsLabel} leaving={leaving.has(e.key)}>
          {e.children}
        </TimelineEvent>
      ))}
    </Timeline>
  );
}
