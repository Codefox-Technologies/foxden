import { z } from "zod/v3";
import { returnToAgent } from "@/lib/ai/agent";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { conversationGetInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const input = z.object({ expectedVersion: z.number().int().nonnegative() }).strict();

export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    const body = input.parse(await readJson(request));
    return dataResponse(await returnToAgent(db, actor, id, body.expectedVersion));
  });
}
