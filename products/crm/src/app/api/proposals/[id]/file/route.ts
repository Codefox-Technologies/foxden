import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { proposalFile } from "@/modules/files/stored-uploads";

export const runtime = "nodejs";

/** A proposal's stored file (`proposalFile`, which `download_proposal_file` calls too). */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  await requireUser();
  const { id } = await params;
  const file = await proposalFile(db, id);
  if ("missing" in file) return NextResponse.json({ error: file.missing }, { status: 404 });
  const downloadName = file.fileName.replace(/["\r\n]/g, "_");
  return new NextResponse(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename="${downloadName}"`,
      "Content-Length": String(file.bytes.length),
    },
  });
}
