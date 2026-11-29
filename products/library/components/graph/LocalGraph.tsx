"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { openInPreview } from "@/lib/links/href";
import { useEffect, useMemo, useState } from "react";
import type { LocalGraphPayload, SuitePayload } from "@/lib/graph/payload";
import { Segmented } from "@/packages/brand/react/Filter";
import { toastError } from "@/packages/brand/react/Toaster";
import type { Scene } from "./canvas";
import { loadLocal, useSuite } from "./data";
import { GraphView } from "./GraphView";
import { radialLayout } from "./layout";
import { INSTRUMENT_LOOK } from "./look";
import { colourOf, shapeOf, spaceSlot } from "./model";
import { pageSize, RECORD_MIN_SIZE } from "./scene";

/**
 * A page's local graph (§7.4): the page in the middle and what it links to and from, one step or two,
 * in the graph's own look, beside the list of what links here. A click opens a page; "Open in the
 * graph" opens the whole graph focused on this one. It sits under the doc, never beside it, so it
 * never takes the reading column's room. The records it links to in Fennec, Arctic and Corsac (and, two
 * steps out, those its neighbours link to) join it from their own request, in the neutral with their
 * product's mark; a click opens one in its product.
 */
const STEPS = [
  { value: "1", label: "1 step" },
  { value: "2", label: "2 steps" },
] as const;

/** The records a local graph draws: each one step past the nearest page here that links it, as nodes and edges. */
function localRecords(local: LocalGraphPayload, suite: SuitePayload | null | undefined) {
  const depthOf = new Map(local.nodes.map((n) => [n.id, n.depth]));
  const records = new Map<number, { depth: 1 | 2; links: number }>();
  const edges: Array<{ from: string; to: string; type: string | null }> = [];
  if (!suite) return { records, edges };
  suite.links.page.forEach((pg, k) => {
    const d = depthOf.get(suite.pages[pg]!);
    if (d === undefined || d >= local.depth) return;
    const r = suite.links.record[k]!;
    const was = records.get(r);
    records.set(r, { depth: Math.min(was?.depth ?? 2, d + 1) as 1 | 2, links: (was?.links ?? 0) + 1 });
    edges.push({ from: suite.pages[pg]!, to: `record:${suite.records.key[r]}`, type: suite.links.type[k]! >= 0 ? suite.types[suite.links.type[k]!]! : null });
  });
  return { records, edges };
}

export function localScene(local: LocalGraphPayload, suite?: SuitePayload | null): Scene {
  const linked = localRecords(local, suite);
  const recordNodes = [...linked.records.entries()].map(([r, x]) => ({ id: `record:${suite!.records.key[r]}`, depth: x.depth, r, links: x.links }));
  const at = radialLayout([...local.nodes, ...recordNodes], [...local.edges, ...linked.edges]);
  const slots = local.spaces.map(spaceSlot);
  return {
    nodes: [
      ...local.nodes.map((n) => ({
        key: n.id,
        x: at.get(n.id)?.x ?? 0,
        y: -(at.get(n.id)?.y ?? 0),
        size: n.depth === 0 ? 12 : Math.max(6, Math.min(10, pageSize(n.degree) * 0.75)),
        color: colourOf(slots[n.space] ?? 0),
        shape: shapeOf(slots[n.space] ?? 0),
        label: n.title,
        ai: n.ai > 0,
        root: n.depth === 0,
        forceLabel: n.depth === 0 || local.nodes.length <= 16 || n.depth === 1,
      })),
      ...recordNodes.map((n) => ({
        key: n.id,
        x: at.get(n.id)?.x ?? 0,
        y: -(at.get(n.id)?.y ?? 0),
        size: Math.max(RECORD_MIN_SIZE, Math.min(10, pageSize(n.links) * 0.75)),
        color: colourOf(0),
        shape: shapeOf(0),
        label: suite!.records.title[n.r]!,
        mark: suite!.apps[suite!.records.app[n.r]!]!.mark,
        forceLabel: local.nodes.length + recordNodes.length <= 16 || n.depth === 1,
      })),
    ],
    edges: [...local.edges, ...linked.edges].map((e, k) => ({
      color: colourOf(slots[local.nodes.find((n) => n.id === e.from)?.space ?? 0] ?? 0),
      key: `${e.from}>${e.to}:${k}`,
      source: e.from,
      target: e.to,
      size: e.from === local.root || e.to === local.root ? (e.type ? 1.6 : 1.1) : 0.6,
      typed: !!e.type,
      label: e.type ?? undefined,
      curvature: 0.12,
    })),
    labels: [],
  };
}

export function LocalGraph({ pageId, initial }: { pageId: string; initial: LocalGraphPayload }) {
  const router = useRouter();
  const [depth, setDepth] = useState<1 | 2>(1);
  const [local, setLocal] = useState<LocalGraphPayload>(initial);
  useEffect(() => {
    if (depth === 1) {
      setLocal(initial);
      return;
    }
    let live = true;
    // Two steps out is the person's choice: a failure is said, and the switch goes back to the one step still drawn.
    loadLocal(pageId, 2).then(
      (l) => live && setLocal(l),
      (error) => {
        if (!live) return;
        toastError("Could not draw two steps out", error);
        setDepth(1);
      },
    );
    return () => {
      live = false;
    };
  }, [depth, pageId, initial]);
  const suite = useSuite({ page: pageId, depth });
  const scene = useMemo(() => localScene(local, suite), [local, suite]);
  const around = local.nodes.length - 1;
  const recordCount = useMemo(() => localRecords(local, suite).records.size, [local, suite]);
  const urlOf = useMemo(() => new Map((suite?.records.key ?? []).map((k, r) => [`record:${k}`, suite!.records.url[r]!])), [suite]);
  return (
    <div className="lib-graph-mini lib-graph-local">
      <div className="lib-graph-mini-head">
        <span className="lib-graph-mini-count">
          {around === 1 ? "1 page" : `${around} pages`}
          {recordCount > 0 && (recordCount === 1 ? " and 1 linked record" : ` and ${recordCount} linked records`)} around it{local.truncated ? ", the best connected" : ""}
        </span>
        <Segmented label="How far" options={STEPS} value={String(depth)} onValueChange={(v) => setDepth(v === "2" ? 2 : 1)} size="sm" />
      </div>
      <GraphView
        className="lib-graph-mini-stage"
        scene={scene}
        look={INSTRUMENT_LOOK}
        compact
        onClick={(id) => {
          if (id.startsWith("record:")) {
            const url = urlOf.get(id);
            if (url) window.open(url, "_blank", "noopener,noreferrer");
          } else if (id !== pageId && !openInPreview(`/p/${id}`)) router.push(`/p/${id}`);
        }}
      >
        <Link className="lib-graph-mini-open" href={`/graph?focus=${encodeURIComponent(pageId)}`} data-graph-reserve>
          Open in the graph
        </Link>
      </GraphView>
    </div>
  );
}
