import { NextRequest, NextResponse } from "next/server";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { uploadProposal } from "@/modules/files/stored-uploads";

export const runtime = "nodejs";

/** A proposal on an opportunity from its form, with or without a file (`uploadProposal`, which `upload_proposal` calls too). */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await requireUser();
  const form = await req.formData();
  const file = form.get("file");
  const result = await uploadProposal(
    db,
    {
      dealId: String(form.get("dealId") ?? ""),
      name: String(form.get("name") ?? ""),
      proposalDate: String(form.get("proposalDate") ?? ""),
      status: String(form.get("status") ?? ""),
      value: String(form.get("value") ?? ""),
      notes: String(form.get("notes") ?? ""),
      file:
        file instanceof File && file.size > 0
          ? { name: file.name, bytes: Buffer.from(await file.arrayBuffer()), type: file.type }
          : undefined,
    },
    user.id,
  );
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  // Full-page form post: send the browser back to the Opportunity, which
  // re-renders (force-dynamic) with the new proposal listed. Build the redirect
  // from APP_ORIGIN, NOT req.url: behind nginx the container sees its own
  // internal address (e.g. http://<container-id>:3000), so `new URL(path, req.url)`
  // would send the browser to an unreachable host (DNS_PROBE_FINISHED_NXDOMAIN).
  return NextResponse.redirect(new URL(`/deals/${String(form.get("dealId") ?? "").trim()}`, env().APP_ORIGIN), { status: 303 });
}
