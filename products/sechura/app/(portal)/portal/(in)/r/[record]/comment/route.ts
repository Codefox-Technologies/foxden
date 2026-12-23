import { CLIENT_UPLOAD, portalComment } from "@/lib/portal/actions";
import { bodyRefusal, formOf, json, portalCaller, refusalResponse, unreadable, uploadsOf } from "../../../../_ui/routes";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ record: string }> }): Promise<Response> {
  const caller = await portalCaller(req, { post: true });
  if ("refuse" in caller) return caller.refuse;
  const refused = bodyRefusal(req);
  if (refused) return refused;
  const form = await formOf(req);
  if (!form) return unreadable();
  try {
    const parent = form.get("parentId");
    const out = await portalComment(caller.actor, {
      recordId: (await params).record, body: String(form.get("body") ?? ""),
      parentId: typeof parent === "string" && parent ? parent : null, files: await uploadsOf(form, CLIENT_UPLOAD.maxFiles),
    });
    return json({ ok: true, commentId: out.commentId });
  } catch (e) {
    return refusalResponse(e);
  }
}
