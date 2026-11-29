import { NextResponse } from "next/server";
import { getAllowedUser } from "@/lib/session";
import { mailboxConnectUrl } from "@/modules/integrations/panels";

export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const connect = mailboxConnectUrl("microsoft", user.id);
  if (!connect.ok) return NextResponse.json({ error: connect.error }, { status: 400 });
  return NextResponse.redirect(connect.url);
}
