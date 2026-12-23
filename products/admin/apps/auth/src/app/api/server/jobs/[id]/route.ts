import { NextResponse } from "next/server";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { appDisplayName } from "@/components/app-mark";
import { db } from "@/db/client";
import { getCurrentAdmin } from "@/lib/session";
import { followServerJob } from "@/modules/server-control/job";

export const dynamic = "force-dynamic";

/**
 * Owners only, like the action that starts a job. The first time a job is seen ended, `followServerJob` drops
 * what Admin remembered of the server's reads and writes the activity entry; its id is the job's, so a second
 * poll writes nothing. Not answering is not failing: the job may be restarting this very service, and the
 * caller asks again.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getCurrentAdmin();
  if (admin?.role !== "owner") return NextResponse.json({ error: "Only an Owner can see server jobs." }, { status: 403 });
  const { id } = await params;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return NextResponse.json({ error: "No such job." }, { status: 404 });
  return NextResponse.json(await followServerJob(db, id, (product) => appDisplayName(product as AppId)), { status: 200 });
}
