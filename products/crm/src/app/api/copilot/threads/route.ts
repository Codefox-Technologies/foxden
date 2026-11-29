import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { copilotOn, listThreads } from "@/modules/copilot/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: the person's 20 most recent CRM Copilot chats, newest first. */
export async function GET() {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await copilotOn(db))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ threads: await listThreads(db, user.id) });
}
