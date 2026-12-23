import { NextRequest, NextResponse } from "next/server";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { uploadPartnerAgreement } from "@/modules/files/stored-uploads";

export const runtime = "nodejs";

/** `uploadPartnerAgreement`, which `upload_partner_agreement` calls too. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const user = await requireUser();
  const { id } = await params;
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "Choose a file to upload" }, { status: 400 });
  }
  const result = await uploadPartnerAgreement(db, id, { name: file.name, bytes: Buffer.from(await file.arrayBuffer()), type: file.type }, user.id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  // From APP_ORIGIN, not req.url: behind nginx the container sees its own internal address.
  return NextResponse.redirect(new URL(`/partners/${id}`, env().APP_ORIGIN), { status: 303 });
}
