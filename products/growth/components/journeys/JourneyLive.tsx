"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { FlowCap, type FlowCapProps, type FlowNode } from "@/packages/brand/react/FlowPath";
import { Avatar } from "@/packages/brand/react/Avatar";
import { LiveFeed } from "@/packages/brand/react/LiveFeed";
import { watchMedia } from "@/components/shell/media";
import { JourneyCanvas } from "./JourneyCanvas";

/**
 * Read only. While the journey is live and the tab is seen, it asks `GET /api/journeys/<id>/live` every
 * ten seconds; nothing else on the page reloads.
 */

export interface FeedRow {
  id: string;
  at: string;
  who: string | null;
  what: string;
  stepId: string | null;
}

export interface JourneyLiveProps {
  journeyId: string;
  label: string;
  nodes: FlowNode[];
  start: Omit<FlowCapProps, "selected" | "onSelect">;
  finish: Omit<FlowCapProps, "selected" | "onSelect">;
  /** By choice: "journey" (nothing chosen), "trigger", "leaves", and each step's id. */
  panes: Readonly<Record<string, ReactNode>>;
  titles: Readonly<Record<string, string>>;
  live: boolean;
  feed: FeedRow[];
  here: Readonly<Record<string, number>>;
  /** The journey's own time zone, in which its times read. */
  timeZone: string;
  note?: ReactNode;
  lead?: ReactNode;
}

const NARROW = "(max-width: 899px)";
/** Below this the canvas has no room beside the path for the feed: it heads the journey's pane instead. */
const ROOMY = "(min-width: 1300px)";
const subscribe = watchMedia(NARROW);
const subscribeRoomy = watchMedia(ROOMY);
const EVERY_MS = 10_000;

const dayOf = (at: string | number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));

/**
 * "08:19" for today, else the day, with its year when it is not this year, in the journey's time zone
 * (so the server's and the browser's first draw agree).
 */
function feedTime(iso: string, timeZone: string): ReactNode {
  const day = dayOf(iso, timeZone);
  const today = dayOf(Date.now(), timeZone);
  if (day === today) return <LocalTime at={iso} tz={timeZone} format="time" zone={false} />;
  const year = day.slice(0, 4) !== today.slice(0, 4);
  return <time dateTime={iso}>{new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) }).format(new Date(iso))}</time>;
}

/** "Just now" only when the newest line is from the last ten minutes. */
const FRESH_MS = 10 * 60_000;
function feedTitle(feed: readonly FeedRow[]): string {
  return feed[0] && Date.now() - new Date(feed[0].at).getTime() < FRESH_MS ? "Just now" : "Latest";
}

export function JourneyLive({ journeyId, label, nodes, start, finish, panes, titles, live, feed: firstFeed, here: firstHere, timeZone, note, lead }: JourneyLiveProps) {
  const narrow = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
  const roomy = useSyncExternalStore(
    subscribeRoomy,
    () => window.matchMedia(ROOMY).matches,
    () => true,
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [feed, setFeed] = useState(firstFeed);
  const [here, setHere] = useState(firstHere);
  const canvas = useRef<HTMLDivElement>(null);
  const seen = useRef(new Set(firstFeed.map((f) => f.id)));

  useEffect(() => {
    if (!live) return;
    let stopped = false;
    const read = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/journeys/${journeyId}/live`, {
          cache: "no-store",
        });
        if (!res.ok || stopped) return;
        const body = (await res.json()) as {
          feed: FeedRow[];
          here: Record<string, number>;
        };
        const fresh = body.feed.filter((f) => !seen.current.has(f.id));
        for (const f of body.feed) seen.current.add(f.id);
        setFeed(body.feed);
        setHere(body.here);
        for (const f of fresh) {
          if (!f.stepId) continue;
          const card = canvas.current?.querySelector<HTMLElement>(`[data-flow-id="${CSS.escape(f.stepId)}"]`);
          if (!card) continue;
          card.classList.remove("growth-jn-ping");
          void card.offsetWidth;
          card.classList.add("growth-jn-ping");
        }
      } catch {
        // A missed read is tried again on the next tick.
      }
    };
    const timer = window.setInterval(read, EVERY_MS);
    const onShow = () => void read();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [live, journeyId]);

  const choose = (key: string) => {
    setChosen(key);
    if (narrow) setDrawer(true);
  };
  const key = chosen && panes[chosen] !== undefined ? chosen : "journey";
  const moving = new Set(
    live
      ? Object.entries(here)
          .filter(([, n]) => n > 0)
          .map(([id]) => id)
      : [],
  );

  const liveFeed =
    live && feed.length ? (
      <LiveFeed
        className="growth-canvas-feed"
        floating={!narrow && roomy}
        title={feedTitle(feed)}
        label="Who just moved through it"
        entries={feed.map((f) => ({
          id: f.id,
          at: feedTime(f.at, timeZone),
          who: f.who ? <><Avatar name={f.who} size="xs" /> {f.who}</> : "A contact no longer here",
          what: f.what,
        }))}
      />
    ) : null;

  const noteLine = note ? <p className="growth-jn-pane-note">{note}.</p> : null;

  return (
    <div className="growth-journey-live" ref={canvas}>
      {narrow && lead ? <div className="growth-inspector growth-inspector-inline growth-jn-lead">{lead}</div> : null}
      <JourneyCanvas
        label={label}
        nodes={nodes}
        selected={chosen}
        onSelect={choose}
        moving={moving}
        feed={!narrow && !roomy ? null : liveFeed}
        start={<FlowCap {...start} selected={chosen === "trigger"} onSelect={() => choose("trigger")} />}
        finish={<FlowCap {...finish} selected={chosen === "leaves"} onSelect={() => choose("leaves")} />}
      />
      {narrow ? (
        <>
          <div className="growth-inspector growth-inspector-inline">
            {panes.journey}
            {noteLine}
          </div>
          <Drawer open={drawer} onClose={() => setDrawer(false)} size="md" closeLabel="Close">
            <DrawerHeader title={titles[key] ?? "The journey"} />
            <div className="growth-inspector growth-inspector-sheet">{panes[key]}</div>
          </Drawer>
        </>
      ) : (
        <aside className="growth-inspector" aria-label={titles[key] ?? "The journey"}>
          {chosen && key !== "journey" ? (
            <Button variant="ghost" size="sm" className="growth-inspector-back" leading={<Icon name="arrow-left" />} onClick={() => setChosen(null)}>
              The journey
            </Button>
          ) : null}
          {key === "journey" ? (
            <>
              {lead}
              {roomy ? null : liveFeed}
            </>
          ) : null}
          {panes[key]}
          {key === "journey" ? noteLine : null}
        </aside>
      )}
    </div>
  );
}
