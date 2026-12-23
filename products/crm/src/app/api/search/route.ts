import { NextRequest, NextResponse } from "next/server";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { stageLabel } from "@/modules/leads/stage-labels";
import { searchRecords } from "@/modules/search/repository";
import { getSettings } from "@/modules/settings/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  await requireUser();
  const [results, settings] = await Promise.all([
    searchRecords(db, req.nextUrl.searchParams.get("q") ?? "", {
      partners: features.module("partners"),
    }),
    getSettings(db),
  ]);
  // A lead's hint names its stage the way the workspace calls it, never as the slug.
  for (const p of results.people) {
    if (p.leadStatus) p.leadStage = stageLabel(settings.leadStageLabels, p.leadStatus);
  }
  return NextResponse.json(results, { headers: { "Cache-Control": "no-store" } });
}
