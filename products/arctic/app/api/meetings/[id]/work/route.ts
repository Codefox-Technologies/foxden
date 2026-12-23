import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionCtx } from "@/lib/auth";
import { putOnBoard, refused, WORK_ITEMS_AT_ONCE, workOfMeeting } from "@/lib/work";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
const HEADERS = { "cache-control": "no-store" };
const answer = (said: object) => NextResponse.json(refused(said) ? { error: said.error } : said, { status: refused(said) ? said.status : 200, headers: HEADERS });
const putSchema = z.object({ boardId: z.string().min(1).max(120), itemIds: z.array(z.string().min(1).max(120)).min(1).max(WORK_ITEMS_AT_ONCE) }).strict();

export async function GET(_req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return answer(await workOfMeeting(ctx, (await params).id));
}

export async function POST(req: Request, { params }: Ctx) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = putSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Choose a board and at least one item." }, { status: 400 });
  return answer(await putOnBoard(ctx, (await params).id, body.data));
}
