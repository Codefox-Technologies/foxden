import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { loadRecordCard } from "@/lib/ui/record-card";
import { RecordPageClient } from "@/components/record/RecordPageClient";

export const dynamic = "force-dynamic";

const isId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

const load = cache(async (id: string) => {
  const actor = await requirePageActor(`/records/${id}`);
  return withReadSnapshot((tx) => loadRecordCard(tx, actor, id));
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  if (!isId(id)) return {};
  try { return { title: (await load(id)).record.title || "Record" }; } catch { return {}; }
}

export default async function RecordPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageActor(`/records/${id}`);
  if (!isId(id)) notFound();
  try {
    const data = await load(id);
    return <div className="wl-page wl-record-page"><RecordPageClient data={data} /></div>;
  } catch (e) {
    if (isDomainError(e) && e.code === "not_found") notFound();
    throw e;
  }
}
