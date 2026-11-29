import { startPhotoImport } from "@/lib/photo-import";

/** Start importing the profile photo from a Microsoft account. See `lib/photo-import.ts`. */
export const dynamic = "force-dynamic";

export function GET() {
  return startPhotoImport("microsoft");
}
