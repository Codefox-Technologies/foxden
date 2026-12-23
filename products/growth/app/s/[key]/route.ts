import { env } from "@/lib/config/env";
import { SHOW_PATH } from "@/lib/forms/show-url";

export const dynamic = "force-dynamic";

/**
 * The address printed in codes, sent in emails and pasted into sites' frames, so it must keep working. It goes
 * on to the one door that shows the form (`lib/forms/show.ts`); an email's handle (`gk`) goes on as `k`.
 */
const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" } as const;

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await params;
  const query = new URL(req.url).searchParams;
  const handle = query.get("gk");
  query.delete("gk");
  if (handle) query.set("k", handle);
  const search = query.toString();
  const location = `${env().BASE_URL.replace(/\/+$/, "")}${SHOW_PATH(key)}${search ? `?${search}` : ""}`;
  return new Response(null, { status: 307, headers: { ...HEADERS, location } });
}
