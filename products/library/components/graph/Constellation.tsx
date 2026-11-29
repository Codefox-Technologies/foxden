"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { openInPreview } from "@/lib/links/href";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useGraph } from "./data";
import { GraphView } from "./GraphView";
import { INKS } from "./canvas";
import { INSTRUMENT_LOOK } from "./look";
import { slotColour } from "./palette";
import { colouring, cut, visible } from "./model";
import { buildScene } from "./scene";

/**
 * The graph as the spine of Library's screens (§7.4): home opens on everything the reader can open,
 * a space on its own pages, each as a small live constellation on white, fitted whole to its card. What changed
 * lately is drawn in the neutral grey mark and a size up, a hub is named, a click opens a page, and the whole graph is one link
 * away. Its figures are the head's (home's tiles), never said again here. A map of next to no links is a field of
 * dust: under `FEW_LINKS` it says so in one line instead. It reads the same payload the graph screen does (kept for
 * a minute), so going on to the graph draws at once. It is fetched, laid out and drawn only once its band comes near
 * the screen (home's sits under its lists), so a screen that opens above it never loads the graph's engines for it.
 */
const WEEK = 7 * 24 * 3600;
const LATEST = 24;
/** Fewer links than this and there is no map worth drawing, only a line saying so. */
export const FEW_LINKS = 3;

export function Constellation(props: { space?: string; label: string; clusterAt: number }) {
  const band = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = band.current;
    if (near || !el) return;
    if (typeof IntersectionObserver === "undefined") return setNear(true);
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "300px 0px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [near]);
  if (near) return <Drawn {...props} />;
  // Its waiting state, as the map draws it before the payload comes, so the band keeps its place and size.
  return (
    <section ref={band} className="lib-graph-mini lib-graph-band" aria-label={props.label}>
      <div className="lib-graph-mini-stage">
        <div className="lib-graph-canvas" />
        <BandText space={props.space}>Mapping the pages…</BandText>
      </div>
    </section>
  );
}

/** The band's key and its way on, in a line of their own above the map, so nothing the map draws ever sits under them. */
function BandText({ space, children }: { space?: string; children: ReactNode }) {
  return (
    <div className="lib-graph-band-text">
      <p className="lib-graph-band-key">{children}</p>
      <OpenGraph space={space} />
    </div>
  );
}

const graphHref = (space?: string) => (space ? `/graph?space=${encodeURIComponent(space)}` : "/graph");
const OpenGraph = ({ space }: { space?: string }) => (
  <Link className="lib-graph-mini-open" href={graphHref(space)}>
    Open the graph
  </Link>
);

function Drawn({ space, label, clusterAt }: { space?: string; label: string; clusterAt: number }) {
  const router = useRouter();
  const { graph, failed } = useGraph(space);
  const view = useMemo(() => {
    if (!graph) return null;
    const { model, positions, payload } = graph;
    const shown = visible(model, {});
    const units = cut(model, shown, { clusterAt, budget: 900 });
    const scene = buildScene(model, positions, { colouring: colouring(model, "space"), shown, units, dust: true, compact: true });
    const week = payload.at - WEEK;
    // The latest few are marked: where work is happening, not everything a busy week touched.
    const latest = new Set(
      payload.nodes.id
        .map((id, i) => ({ id, at: payload.nodes.changed[i]! }))
        .filter((c) => c.at >= week)
        .sort((a, b) => b.at - a.at)
        .slice(0, LATEST)
        .map((c) => c.id),
    );
    for (const n of scene.nodes) if (latest.has(n.key)) n.glow = true;
    return { scene, links: model.pairs.length, latest: latest.size };
  }, [graph, clusterAt]);

  if (failed) return null;
  const href = graphHref(space);
  const open = <OpenGraph space={space} />;
  if (view && view.links < FEW_LINKS)
    return (
      <section className="lib-graph-mini lib-graph-band lib-graph-few" aria-label={label}>
        <p>{view.links === 0 ? "None of these pages links to another yet, so there is no map to draw." : "Only a few of these pages link to each other yet, so there is no map to draw."}</p>
        {open}
      </section>
    );
  return (
    <section className="lib-graph-mini lib-graph-band" aria-label={label}>
      <GraphView
        className="lib-graph-mini-stage"
        scene={view?.scene ?? null}
        look={INSTRUMENT_LOOK}
        compact
        orbit
        fitAll
        onClick={(key) => {
          if (key.startsWith("space:") || key.startsWith("branch:")) router.push(href);
          else if (!openInPreview(`/p/${key}`)) router.push(`/p/${key}`);
        }}
      >
        <BandText space={space}>
          {!view ? (
            "Mapping the pages…"
          ) : view.latest > 0 ? (
            <>
              <i aria-hidden style={{ background: INKS.lately(INSTRUMENT_LOOK, slotColour(1)) }} /> Changed lately
            </>
          ) : null}
        </BandText>
      </GraphView>
    </section>
  );
}
