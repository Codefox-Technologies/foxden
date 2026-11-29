import { NextResponse } from "next/server";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { appDisplayName } from "@/components/app-mark";
import { db } from "@/db/client";
import { getCurrentAdmin } from "@/lib/session";
import { followServerJob } from "@/modules/server-control/job";

export const dynamic = "force-dynamic";

/**
 * How one server job is doing, for the button that started it (`components/server-op.tsx`). Owners only, like the
 * action that starts a job. While Admin itself restarts this route does not answer, and the button keeps asking.
 *
 * A job that has ended says why it failed in the command's own words (`jobFailure`), and the first time it is seen
 * ended two things follow (`followServerJob`, shared with Admin's MCP tool): what Admin remembered of the server's
 * reads is dropped, so the next page shows what the job changed, and the activity log gets the entry for how it
 * ended. Both are safe to repeat: the entry's id is the job's, so a second poll writes nothing. Not answering is
 * not failing: the job may be restarting this very service, and the caller asks again.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getCurrentAdmin();
  if (admin?.role !== "owner") return NextResponse.json({ error: "Only an Owner can see server jobs." }, { status: 403 });
  const { id } = await params;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return NextResponse.json({ error: "No such job." }, { status: 404 });
  return NextResponse.json(await followServerJob(db, id, (product) => appDisplayName(product as AppId)), { status: 200 });
}
