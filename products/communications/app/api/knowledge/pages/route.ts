import { z } from "zod/v3";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { searchParams } from "@/lib/http/schemas";
import { importPage, pageReader, pagesLinked, pagesToChoose } from "@/lib/knowledge/pages";

export const dynamic = "force-dynamic";
const findSchema = z.object({ q: z.string().max(200).default("") }).strict();
const importSchema = z.union([
  z.object({ inboxId: z.string().uuid(), audience: z.enum(["external", "internal"]), pageId: z.string().min(1).max(120) }).strict(),
  z.object({ sourceId: z.string().uuid(), expectedRevision: z.number().int().nonnegative() }).strict(),
]);

/** The pages in Documents this manager may answer from; `linked` is false where there is no Documents to ask. */
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { q } = findSchema.parse(searchParams(request));
    if (!pagesLinked()) return dataResponse({ linked: false, pages: [] });
    return dataResponse({ linked: true, pages: await pagesToChoose(db, actor, await pageReader(db, request, actor), q) });
  });
}

/** A page's text as a draft, read as the manager pressing. */
export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const input = importSchema.parse(await readJson(request));
    return dataResponse(await importPage(db, actor, await pageReader(db, request, actor), input), { status: 201 });
  });
}
