import type { NextRequest } from "next/server";
import { mailboxRoute, type MailboxRouteContext } from "@/modules/integrations/panel-routes";

export const runtime = "nodejs";

export const GET = (req: NextRequest, ctx: MailboxRouteContext) => mailboxRoute("GET", req, ctx);
export const POST = (req: NextRequest, ctx: MailboxRouteContext) => mailboxRoute("POST", req, ctx);
