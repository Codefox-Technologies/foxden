import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { deleteConnection as deleteGoogleConnection } from "@/modules/integrations/google/connection";
import { invalidateCachePrefix } from "@/modules/integrations/google/signals";
import { deleteConnection as deleteMicrosoftConnection } from "@/modules/integrations/microsoft/connection";
import { googlePanel, importPhotos, mailboxConnectUrl, mailboxStatus, microsoftPanel } from "@/modules/integrations/panels";
import { panelEvents, panelImport, panelMessages, panelSignals, type PanelAnswer, type PanelProvider } from "./panel-core";

interface Mailbox {
  name: "google" | "microsoft";
  panel: PanelProvider;
  /** Forgets the person's grant, and what was read with it. */
  disconnect: (userId: string) => Promise<void>;
}

const MAILBOXES: Record<Mailbox["name"], Mailbox> = {
  google: {
    name: "google",
    panel: googlePanel,
    disconnect: async (userId) => {
      await db.transaction((tx) => deleteGoogleConnection(tx, userId));
      invalidateCachePrefix(`signals:${userId}:`);
    },
  },
  microsoft: {
    name: "microsoft",
    panel: microsoftPanel,
    disconnect: async (userId) => {
      await db.transaction((tx) => deleteMicrosoftConnection(tx, userId));
      invalidateCachePrefix(`ms-signals:${userId}:`);
    },
  },
};

type Call = (box: Mailbox, userId: string, req: NextRequest) => Promise<NextResponse>;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status });
const answer = (a: PanelAnswer) => json(a.body, a.status);

function subjectOf(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  return { dealId: params.get("dealId"), leadId: params.get("leadId"), contactId: params.get("contactId") };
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

const CALLS: Record<"GET" | "POST", Record<string, Call>> = {
  GET: {
    /** Off to the provider's consent page. */
    connect: async (box, userId) => {
      const connect = mailboxConnectUrl(box.name, userId);
      return connect.ok ? NextResponse.redirect(connect.url) : json({ error: connect.error }, 400);
    },
    /** `?dealId=|leadId=|contactId=` */
    events: async (box, userId, req) => answer(await panelEvents(box.panel, userId, subjectOf(req))),
    /** `?dealId=|leadId=|contactId=&q=&skip=` */
    messages: async (box, userId, req) => {
      const params = req.nextUrl.searchParams;
      const skip = Math.max(0, Number(params.get("skip") ?? 0) || 0);
      return answer(await panelMessages(box.panel, userId, subjectOf(req), { query: params.get("q"), skip }));
    },
    /** `?dealId=|leadId=|contactId=` */
    signals: async (box, userId, req) => answer(await panelSignals(box.panel, userId, subjectOf(req))),
    status: async (box, userId) => json(await mailboxStatus(box.name, userId)),
  },
  POST: {
    disconnect: async (box, userId) => {
      await box.disconnect(userId);
      return json({ ok: true });
    },
    import: async (box, userId, req) => {
      if (!box.panel.enabled()) return json({ error: box.panel.offError }, 503);
      const parsed = importSchema.safeParse(await req.json().catch(() => null));
      if (!parsed.success) return json({ error: "invalid body" }, 400);
      return answer(await panelImport(box.panel, userId, parsed.data));
    },
    /** A real provider only. */
    "import-photos": async (box, userId) => {
      if (!box.panel.enabled()) return json({ error: box.panel.offError }, 503);
      const result = await importPhotos(box.panel, userId);
      return result === "not_connected" ? json({ error: "not_connected" }, 409) : json(result);
    },
  },
};

export type MailboxRouteContext = { params: Promise<{ provider: string; call: string }> };

/** For somebody signed in whom the access feed still allows. */
export async function mailboxRoute(method: "GET" | "POST", req: NextRequest, ctx: MailboxRouteContext): Promise<NextResponse> {
  const { provider, call } = await ctx.params;
  const known = Object.hasOwn(MAILBOXES, provider) && (Object.hasOwn(CALLS.GET, call) || Object.hasOwn(CALLS.POST, call));
  if (!known) return json({ error: "not found" }, 404);
  if (!Object.hasOwn(CALLS[method], call)) return new NextResponse(null, { status: 405 });
  const user = await getAllowedUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  return CALLS[method][call]!(MAILBOXES[provider as Mailbox["name"]], user.id, req);
}
