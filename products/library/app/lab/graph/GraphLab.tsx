"use client";

import { useEffect, useState } from "react";
import type { SuitePayload } from "@/lib/graph/payload";
import { GraphScreenLoaded } from "@/components/graph/GraphScreen";
import { PreviewProvider } from "@/components/preview/PreviewProvider";
import { layout, layoutSuite } from "@/components/graph/layout";
import { buildModel, withSuite } from "@/components/graph/model";
import { syntheticPayload, syntheticSuite } from "@/components/graph/synthetic";

/**
 * The graph screen over `pages` synthetic pages and `records` synthetic records in the suite; what preparing the
 * pages took is on `<main data-prepare-ms>`, and joining and placing the records on `data-suite-ms`.
 */
export function GraphLab({ pages, clusterAt, records }: { pages: number; clusterAt: number; records: number }) {
  const [graph, setGraph] = useState<{ model: ReturnType<typeof buildModel>; positions: ReturnType<typeof layout>; suite: SuitePayload | null; ms: number; suiteMs: number } | null>(null);
  useEffect(() => {
    const t = performance.now();
    const payload = syntheticPayload(pages);
    const model = buildModel(payload);
    const positions = layout(model);
    const t1 = performance.now();
    const suite = records ? syntheticSuite(payload, records) : null;
    layoutSuite(withSuite(model, suite), positions);
    setGraph({ model, positions, suite, ms: Math.round(t1 - t), suiteMs: Math.round(performance.now() - t1) });
  }, [pages, records]);
  return (
    // The real screen reads a page beside the map through the app's side panel, which the lab mounts as the app's layout does.
    <PreviewProvider>
      <main className="lib-graph-lab" data-prepare-ms={graph?.ms} data-suite-ms={graph?.suiteMs} data-pages={pages}>
        {graph && <GraphScreenLoaded model={graph.model} positions={graph.positions} suite={graph.suite} clusterAt={clusterAt} />}
      </main>
    </PreviewProvider>
  );
}
