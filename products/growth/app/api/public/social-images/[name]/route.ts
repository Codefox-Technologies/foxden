import { and, eq, gt } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { socialRenditions } from "@/lib/db/schema";
import { RENDITION_TTL_MS } from "@/lib/social/pictures";
import { getObject } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NAME = /^[0-9a-f]{32}\.jpg$/;

/** For Meta's servers, by its random name, for 48 hours after it was made; then not found, its object gone. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  if (!NAME.test(name)) return new Response("Not found", { status: 404 });
  const [row] = await getDb().select({ name: socialRenditions.name }).from(socialRenditions).where(and(eq(socialRenditions.name, name), gt(socialRenditions.createdAt, new Date(Date.now() - RENDITION_TTL_MS)))).limit(1);
  if (!row) return new Response("Not found", { status: 404 });
  try {
    const bytes = await getObject(`social/${name}`);
    return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=3600" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
