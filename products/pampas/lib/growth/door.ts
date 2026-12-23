import { NextResponse } from "next/server";
import { growthPampasRefusalSchema, type GrowthPampasRefusal } from "@codefox/shared/contracts/pampas-growth.ts";

const STATUS: Record<GrowthPampasRefusal["error"], number> = { not_linked: 404, bad_signature: 401, bad_request: 400, unknown_form: 404, too_many: 422 };

export function refusal(error: GrowthPampasRefusal["error"], message: string, status = STATUS[error]): NextResponse {
  return NextResponse.json(growthPampasRefusalSchema.parse({ error, message }), { status });
}
