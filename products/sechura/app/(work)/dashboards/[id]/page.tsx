import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { loadDashboard } from "@/lib/dashboards/commands";
import { loadBuilderCatalog } from "@/lib/ui/dashboards";
import { DashboardClient } from "@/components/dashboards/DashboardClient";
import "@/components/dashboards/dashboards.css";

export const dynamic = "force-dynamic";

const load = cache(async (id: string) => {
  const actor = await requirePageActor(`/dashboards/${id}`);
  return withReadSnapshot(async (tx) => {
    const data = await loadDashboard(tx, actor, id);
    return { actor, data, catalog: data.dashboard.mine ? await loadBuilderCatalog(tx, actor) : null };
  });
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  try { return { title: (await load((await params).id)).data.dashboard.name }; } catch { return { title: "Dashboard" }; }
}

/** Unknown and not-yours are the same not-found. */
export default async function DashboardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const { actor, data, catalog } = await load(id);
    return <DashboardClient data={data} catalog={catalog} canShare={actor.principal.kind === "member"} />;
  } catch (e) {
    if (isDomainError(e) && e.code === "not_found") notFound();
    throw e;
  }
}
