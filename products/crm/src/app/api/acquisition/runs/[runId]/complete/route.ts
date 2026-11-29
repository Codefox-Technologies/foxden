import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { completeAcquisitionRun } from "@/modules/acquisition/runs";
import { acquisitionRunCompletionSchema } from "@/modules/acquisition/validation";
import { mapAcquisitionRunError, readAuthenticatedAcquisitionRequest } from "../../../request";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const request = await readAuthenticatedAcquisitionRequest(req);
  if ("error" in request) return NextResponse.json({ error: request.error }, { status: request.status });
  const parsed = acquisitionRunCompletionSchema.safeParse(request.json);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 422 });
  const { runId } = await context.params;
  try {
    await db.transaction((tx) => completeAcquisitionRun(tx, runId, parsed.data));
    return NextResponse.json({ completed: true });
  } catch (error) {
    return mapAcquisitionRunError(error, "completion");
  }
}
