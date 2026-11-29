import type { Metadata } from "next";
import { requirePageUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { GraphScreen } from "@/components/graph/GraphScreen";
import { Crumbs } from "@/components/shell/Crumbs";

export const metadata: Metadata = { title: "Graph" };

type Params = { searchParams?: Promise<{ focus?: string; space?: string; view?: string; changed?: string; agents?: string }> };

/**
 * The graph (design §7.4): every page the reader can open and every link between them. The page
 * itself carries nothing but the reader's check and the operator's cluster threshold; the graph comes
 * from `/api/graph` under the same session, so it is never in the HTML. The address may open it on a space, a
 * page, the list, or one of Home's figures (`changed=week`, `agents=week`), each a filter the reader can clear.
 */
export default async function GraphPage({ searchParams }: Params) {
  await requirePageUser();
  const { focus, space, view, changed, agents } = (await searchParams) ?? {};
  return (
    <>
      <Crumbs items={[{ label: "Graph" }]} />
      <GraphScreen clusterAt={env().LIBRARY_GRAPH_CLUSTER_AT} focus={focus} space={space} view={view} changed={changed} agents={agents} />
    </>
  );
}
