import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { env, microsoftMailConfig } from "@/config/env";
import { getAllowedUser } from "@/lib/session";
import { invalidateCachePrefix } from "@/modules/integrations/google/signals";
import { saveConnection } from "@/modules/integrations/microsoft/connection";
import { graphMe } from "@/modules/integrations/microsoft/graph";
import { allowedTenantOf, emailFromIdToken, exchangeCode, verifyState } from "@/modules/integrations/microsoft/oauth";

export const runtime = "nodejs";

/**
 * Microsoft's redirect back from the Outlook mail and calendar consent.
 *
 * The rules Google's connect callback keeps: the signed state names who
 * asked, and only that person's own session (one the access feed still allows)
 * may finish, else a member could send a colleague the consent link and keep
 * the colleague's mailbox on their own account. On top, the granted mailbox
 * must sit in a directory ENTRA_ALLOWED_TENANTS admits.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const settingsUrl = `${env().APP_ORIGIN}/settings/integrations`;
  const params = req.nextUrl.searchParams;
  const userId = verifyState(params.get("state"));
  const code = params.get("code");
  const config = microsoftMailConfig();
  if (!userId || !code || !config) return NextResponse.redirect(`${settingsUrl}?microsoft=error`);
  try {
    if ((await getAllowedUser())?.id !== userId) {
      console.warn("microsoft oauth callback refused: the browser is not the account that asked");
      return NextResponse.redirect(`${settingsUrl}?microsoft=error`);
    }
    const tokens = await exchangeCode(code);
    const tenantId = allowedTenantOf(tokens.id_token, config.allowedTenants);
    if (!tenantId) {
      console.warn("microsoft oauth callback refused: the mailbox's directory is not in ENTRA_ALLOWED_TENANTS");
      return NextResponse.redirect(`${settingsUrl}?microsoft=error`);
    }
    // Graph's own address first: it is the one mail and attendee rows carry.
    const accountEmail = (await graphMe(tokens.access_token)) ?? emailFromIdToken(tokens.id_token);
    await db.transaction((tx) => saveConnection(tx, userId, tokens, accountEmail, tenantId));
    invalidateCachePrefix(`ms-signals:${userId}:`);
    return NextResponse.redirect(`${settingsUrl}?microsoft=connected`);
  } catch (err) {
    console.error("microsoft oauth callback failed:", err);
    return NextResponse.redirect(`${settingsUrl}?microsoft=error`);
  }
}
