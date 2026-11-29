import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";
import { parseWhatsAppConnectionInput, whatsAppRevisionInputSchema } from "@/lib/http/whatsapp";
import { connectWhatsApp, disconnectWhatsApp, getWhatsAppConnection } from "@/lib/whatsapp/connection";
import { graphBackend } from "@/lib/whatsapp/graph";

export const dynamic = "force-dynamic";

// The instance's WhatsApp number: its state, connecting or replacing the four Meta credentials
// (checked with Meta before any of them is stored), and disconnecting. Administrators only — the role check lives in
// `lib/whatsapp/connection.ts`, as Slack's does, so the MCP tools and a script cannot reach past it.
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await getWhatsAppConnection(db, actor));
  });
}

export async function PUT(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const input = parseWhatsAppConnectionInput(await readJson(request));
    return dataResponse(await connectWhatsApp(db, graphBackend(), actor, input));
  });
}

export async function DELETE(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const input = whatsAppRevisionInputSchema.parse(await readJson(request));
    return dataResponse(await disconnectWhatsApp(db, actor, input));
  });
}
