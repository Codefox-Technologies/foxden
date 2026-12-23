import { requireApiUser } from "@/lib/auth/require";
import { getObject } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NAME = /^[0-9a-f]{32}\.jpg$/;

/** Signed in. Only the random name it was kept under (`cards/<32 hex>.jpg`); anything else is not found. */
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { name } = await params;
  if (!NAME.test(name)) return new Response("Not found", { status: 404 });
  try {
    const bytes = await getObject(`cards/${name}`);
    return new Response(new Uint8Array(bytes), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
