import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { heartbeatRun } from "@/modules/acquisition/runs";
import { acquisitionHeartbeatSchema } from "@/modules/acquisition/validation";
import { mapAcquisitionRunError, readAuthenticatedAcquisitionRequest } from "../../../request";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const request = await readAuthenticatedAcquisitionRequest(req);
  if ("error" in request) return NextResponse.json({ error: request.error }, { status: request.status });
  const parsed = acquisitionHeartbeatSchema.safeParse(request.json);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 422 });
  const { runId } = await context.params;
  try {
    const result = await db.transaction((tx) => heartbeatRun(tx, runId, parsed.data));
    return NextResponse.json(result);
  } catch (error) {
    return mapAcquisitionRunError(error, "heartbeat");
  }
}
