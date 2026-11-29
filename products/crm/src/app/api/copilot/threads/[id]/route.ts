import { NextResponse } from "next/server";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { copilotOn, readThread } from "@/modules/copilot/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: one of the person's chats with its messages. Somebody else's is a 404, as if it did not exist. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await copilotOn(db))) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const thread = await readThread(db, user.id, (await params).id);
  if (!thread) return NextResponse.json({ error: "That chat is not here." }, { status: 404 });
  return NextResponse.json(thread);
}
