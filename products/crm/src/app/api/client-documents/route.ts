import { NextResponse, type NextRequest } from "next/server";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { MAX_DOCUMENT_BYTES } from "@/modules/client-record/content";
import { addDocument, addDocumentVersion } from "@/modules/client-record/documents";
import { RecordError } from "@/modules/client-record/errors";
import { titleFromUpload } from "./shape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A form's own overhead on top of the file: its boundaries and the other fields. */
const FORM_OVERHEAD_BYTES = 1024 * 1024;

const field = (form: FormData, name: string): string | undefined => {
  const value = form.get(name);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

const tooLarge = () => NextResponse.json({ error: "The file is over 25 MB, the most one document version holds." }, { status: 413 });

/**
 * With `documentId` it is a new version of that document. A refused session is a 401 (`getAllowedUser`),
 * as the card fetches this. The client's file name is only passed on as a name; the service sanitises it
 * and types the bytes from themselves. Refused here too while the documents module is off.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!features.module("documents")) return NextResponse.json({ error: "not found" }, { status: 404 });

  // A declared length past the cap is refused before a byte is read.
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_DOCUMENT_BYTES + FORM_OVERHEAD_BYTES) return tooLarge();

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Send the document as a form upload, with the file or the text in it." }, { status: 400 });
  }
  const upload = form.get("file");
  const file = upload instanceof File && upload.size > 0 ? upload : null;
  if (file && file.size > MAX_DOCUMENT_BYTES) return tooLarge();
  // A form's encoding turns every line break of a text field into CRLF; the text is kept as the person gave
  // it.
  const raw = form.get("text");
  const text = typeof raw === "string" ? raw.replace(/\r\n/g, "\n") : undefined;
  const bytes = file ? Buffer.from(await file.arrayBuffer()) : undefined;
  const fileName = file?.name || undefined;
  const contentType = file?.type || undefined;
  const note = field(form, "note");
  const actor = { userId: user.id, role: user.role };

  try {
    const documentId = field(form, "documentId");
    if (documentId) {
      return NextResponse.json(await addDocumentVersion(db, actor, { documentId, text, bytes, fileName, contentType, note }));
    }
    const companyId = field(form, "companyId");
    if (!companyId) return NextResponse.json({ error: "Name the company the document belongs to." }, { status: 400 });
    return NextResponse.json(
      await addDocument(db, actor, {
        companyId,
        dealId: field(form, "dealId"),
        kind: field(form, "kind"),
        title: field(form, "title") ?? titleFromUpload(fileName, text),
        audience: field(form, "audience"),
        text,
        bytes,
        fileName,
        contentType,
        note,
      }),
    );
  } catch (err) {
    if (err instanceof RecordError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error("[documents] upload failed:", err);
    return NextResponse.json({ error: "Could not save that document." }, { status: 500 });
  }
}
