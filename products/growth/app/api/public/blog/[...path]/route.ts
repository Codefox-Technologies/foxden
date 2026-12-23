import { after } from "next/server";
import { serveBlog } from "@/lib/blog/serve";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * No session is read, only whether its cookie is there, so a member's own look is not a view. A view is counted
 * after the answer has gone.
 */
type Params = { params: Promise<{ path: string[] }> };

export async function GET(req: Request, { params }: Params): Promise<Response> {
  return serveBlog(req, (await params).path, { later: (task) => after(task) });
}

export async function HEAD(req: Request, { params }: Params): Promise<Response> {
  return serveBlog(req, (await params).path);
}

/** The host gate sends every method on the blog's own address here. */
async function gone(req: Request, { params }: Params): Promise<Response> {
  return serveBlog(req, (await params).path);
}
export { gone as POST, gone as PUT, gone as PATCH, gone as DELETE, gone as OPTIONS };
