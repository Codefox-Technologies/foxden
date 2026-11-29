import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { documentVersions } from "@/db/schema";
import { getAllowedUser } from "@/lib/session";
import { getDocument, READ_MAX_CHARS } from "@/modules/client-record/documents";
import { RecordError } from "@/modules/client-record/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /api/client-documents/[versionId]/text?offset=N`: one window of a
 * version's stored text, for a card that drew the first window and offers
 * the rest (the Profile card). The same read as `get_document`,
 * so the confidential setting holds; any refusal is a bare 404.
 */
export async function GET(req: Request, ctx: { params: Promise<{ versionId: string }> }): Promise<Response> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!features.module("documents")) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { versionId } = await ctx.params;
  const offset = Math.max(Number(new URL(req.url).searchParams.get("offset") ?? 0) || 0, 0);
  const [row] = await db.select({ documentId: documentVersions.documentId }).from(documentVersions).where(eq(documentVersions.id, versionId)).limit(1);
  if (!row) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    const page = await getDocument(db, { userId: user.id, role: user.role }, { id: row.documentId, versionId, offset, limit: READ_MAX_CHARS });
    return NextResponse.json(
      { text: page.text, offset: page.offset, totalChars: page.totalChars, more: page.more, nextOffset: page.nextOffset ?? null },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (err) {
    if (err instanceof RecordError) return NextResponse.json({ error: "not found" }, { status: 404 });
    throw err;
  }
}
