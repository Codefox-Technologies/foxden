import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { leaseDueCampaign } from "@/modules/acquisition/runs";
import { acquisitionLeaseRequestSchema } from "@/modules/acquisition/validation";
import { mapAcquisitionRunError, readAuthenticatedAcquisitionRequest } from "../../request";

export const runtime = "nodejs";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const request = await readAuthenticatedAcquisitionRequest(req);
  if ("error" in request) return NextResponse.json({ error: request.error }, { status: request.status });
  const parsed = acquisitionLeaseRequestSchema.safeParse(request.json);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 422 });
  const idempotencyKey = req.headers.get("x-idempotency-key");
  if (!idempotencyKey || idempotencyKey.length > 300) {
    return NextResponse.json({ error: "missing idempotency key" }, { status: 400 });
  }
  try {
    const lease = await db.transaction((tx) =>
      leaseDueCampaign(tx, parsed.data, idempotencyKey),
    );
    if (!lease) return new NextResponse(null, { status: 204 });
    return NextResponse.json(lease);
  } catch (error) {
    return mapAcquisitionRunError(error, "lease");
  }
}
