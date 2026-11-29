import { NextResponse } from "next/server";
import { getAllowedUser } from "@/lib/session";
import { mailboxStatus } from "@/modules/integrations/panels";

export const runtime = "nodejs";

export async function GET(): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await mailboxStatus("microsoft", user.id));
}
