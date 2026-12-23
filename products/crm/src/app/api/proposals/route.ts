import { NextRequest, NextResponse } from "next/server";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { uploadProposal } from "@/modules/files/stored-uploads";

export const runtime = "nodejs";

/** `uploadProposal`, which `upload_proposal` calls too. */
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
  // Full-page form post: send the browser back to the opportunity. From APP_ORIGIN, not req.url: behind
  // nginx the container sees its own internal address.
  return NextResponse.redirect(new URL(`/deals/${String(form.get("dealId") ?? "").trim()}`, env().APP_ORIGIN), { status: 303 });
}
