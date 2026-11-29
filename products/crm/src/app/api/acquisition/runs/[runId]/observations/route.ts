import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { ingestObservationBatch } from "@/modules/acquisition/runs";
import { acquisitionObservationBatchSchema } from "@/modules/acquisition/validation";
import { mapAcquisitionRunError, readAuthenticatedAcquisitionRequest } from "../../../request";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const request = await readAuthenticatedAcquisitionRequest(req);
  if ("error" in request) return NextResponse.json({ error: request.error }, { status: request.status });
  const parsed = acquisitionObservationBatchSchema.safeParse(request.json);
  if (!parsed.success) return NextResponse.json({ error: "invalid contract" }, { status: 422 });
  const idempotencyKey = req.headers.get("x-idempotency-key");
  if (!idempotencyKey || idempotencyKey.length > 300) {
    return NextResponse.json({ error: "missing idempotency key" }, { status: 400 });
  }
  const { runId } = await context.params;
  try {
    const result = await db.transaction((tx) =>
      ingestObservationBatch(tx, runId, idempotencyKey, request.rawBody, parsed.data),
    );
    return NextResponse.json(result);
  } catch (error) {
    return mapAcquisitionRunError(error, "observation ingestion");
  }
}
