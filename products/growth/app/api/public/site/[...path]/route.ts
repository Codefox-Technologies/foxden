import { after } from "next/server";
import { serveSite } from "@/lib/pages/serve";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * No session is read, only whether its cookie is there, so a member's own look is not a view. A view is counted
 * after the answer has gone.
 */
type Params = { params: Promise<{ path: string[] }> };

export async function GET(req: Request, { params }: Params): Promise<Response> {
  return serveSite(req, (await params).path, { later: (task) => after(task) });
}

export async function HEAD(req: Request, { params }: Params): Promise<Response> {
  return serveSite(req, (await params).path);
}

/** The proxy sends every method on an address of the company's own here. */
async function gone(req: Request, { params }: Params): Promise<Response> {
  return serveSite(req, (await params).path);
}
export { gone as POST, gone as PUT, gone as PATCH, gone as DELETE, gone as OPTIONS };
