import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { instanceFonts } from "@/lib/db/schema";
import { jsonError } from "@/lib/http";
import { getObject } from "@/lib/storage";

export const dynamic = "force-dynamic";

const FONT_ID = /^fnt_[0-9A-Za-z]{16}$/;
const FONT_FILE = /^[0-9]+\.woff2$/;
const notFound = () => jsonError("file_not_found", 404);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; file: string }> },
) {
  const { id, file } = await params;
  if (!FONT_ID.test(id) || !FONT_FILE.test(file)) return notFound();

  const weight = Number(file.slice(0, -".woff2".length));
  const [font] = await db
    .select({ files: instanceFonts.files })
    .from(instanceFonts)
    .where(eq(instanceFonts.id, id))
    .limit(1);
  const stored = font?.files.find((item) => item.weight === weight);
  if (!stored) return notFound();

  try {
    const bytes = await getObject(stored.file);
    return new Response(new Uint8Array(bytes), {
      headers: {
        "content-type": "font/woff2",
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return notFound();
  }
}
