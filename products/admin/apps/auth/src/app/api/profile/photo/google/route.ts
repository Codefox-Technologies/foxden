import { startPhotoImport } from "@/lib/photo-import";

/** Start importing the profile photo from a Google account. See `lib/photo-import.ts`. */
export const dynamic = "force-dynamic";

export function GET() {
  return startPhotoImport("google");
}
