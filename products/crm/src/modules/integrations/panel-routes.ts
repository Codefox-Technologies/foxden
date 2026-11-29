import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v3";
import { getAllowedUser } from "@/lib/session";
import { importPhotos } from "@/modules/integrations/panels";
import { panelEvents, panelImport, panelMessages, panelSignals, type PanelAnswer, type PanelProvider } from "./panel-core";

export type { PanelProvider } from "./panel-core";

/**
 * The record panel's four routes (messages, events, signals, import), once,
 * for every mailbox provider. `/api/integrations/google/*` and
 * `/api/integrations/microsoft/*` are each a line over these. What each one
 * does is `panel-core.ts`, which the mailbox MCP tools call too: this file only
 * reads the request and the session and writes the answer.
 */

const notConnected = () => NextResponse.json({ error: "not_connected" }, { status: 409 });
const answer = (a: PanelAnswer) => NextResponse.json(a.body, { status: a.status });

function subjectOf(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  return { dealId: params.get("dealId"), leadId: params.get("leadId"), contactId: params.get("contactId") };
}

export function messagesRoute(p: PanelProvider) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const user = await getAllowedUser();
    if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const params = req.nextUrl.searchParams;
    const skip = Math.max(0, Number(params.get("skip") ?? 0) || 0);
    return answer(await panelMessages(p, user.id, subjectOf(req), { query: params.get("q"), skip }));
  };
}

export function eventsRoute(p: PanelProvider) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const user = await getAllowedUser();
    if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    return answer(await panelEvents(p, user.id, subjectOf(req)));
  };
}

export function signalsRoute(p: PanelProvider) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const user = await getAllowedUser();
    if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    return answer(await panelSignals(p, user.id, subjectOf(req)));
  };
}

export function photosRoute(p: PanelProvider) {
  return async (): Promise<NextResponse> => {
    const user = await getAllowedUser();
    if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (!p.enabled()) return NextResponse.json({ error: p.offError }, { status: 503 });
    const result = await importPhotos(p, user.id);
    return result === "not_connected" ? notConnected() : NextResponse.json(result);
  };
}

const importSchema = z
  .object({
    dealId: z.string().min(1).optional(),
    leadId: z.string().min(1).optional(),
    contactId: z.string().min(1).optional(),
    messageId: z.string().min(1),
  })
  .refine((v) => Boolean(v.dealId || v.leadId || v.contactId), {
    message: "dealId, leadId or contactId required",
  });

/** POST …/import: one message onto a timeline (`panelImport` says how). */
export function importRoute(p: PanelProvider) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const user = await getAllowedUser();
    if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (!p.enabled()) return NextResponse.json({ error: p.offError }, { status: 503 });
    const parsed = importSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "invalid body" }, { status: 400 });
    return answer(await panelImport(p, user.id, parsed.data));
  };
}
