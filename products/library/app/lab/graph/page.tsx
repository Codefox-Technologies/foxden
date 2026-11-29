import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GraphLab } from "./GraphLab";

// The graph lab: the graph screen over a synthetic company of any size (`?n=50000`), with as many records in the
// suite as `?records=` asks (none by default), for checking the graph at scale and for looking at. Served only
// when LIBRARY_LAB=1, like the editor lab, so it never ships enabled.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Graph lab", robots: { index: false } };

export default async function GraphLabPage({ searchParams }: { searchParams: Promise<{ n?: string; at?: string; records?: string }> }) {
  if (process.env.LIBRARY_LAB !== "1") notFound();
  const { n, at, records } = await searchParams;
  return (
    <GraphLab
      pages={Math.min(Math.max(Number(n) || 50_000, 10), 200_000)}
      clusterAt={Math.max(1, Number(at) || 5_000)}
      records={Math.min(Math.max(Number(records) || 0, 0), 20_000)}
    />
  );
}
