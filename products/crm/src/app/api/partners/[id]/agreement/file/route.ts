import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { partnerAgreementFile } from "@/modules/files/stored-uploads";
import { attachmentDisposition } from "@/app/api/client-documents/shape";

export const runtime = "nodejs";

/** A partner's agreement file (`partnerAgreementFile`, which `download_partner_agreement` calls too). */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  await requireUser();
  const { id } = await params;
  const file = await partnerAgreementFile(db, id);
  if ("missing" in file) return NextResponse.json({ error: file.missing }, { status: 404 });
  return new NextResponse(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": attachmentDisposition(file.fileName),
      "Content-Length": String(file.bytes.length),
    },
  });
}
