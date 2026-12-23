import { GET as pdfjsData } from "@/app/api/pdfjs/[version]/[dir]/[file]/route";

/**
 * PDF.js' public files under the room link's own path, because the rooms' origin serves nothing under
 * /api/.
 */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ token: string; version: string; dir: string; file: string }> }): Promise<Response> {
  const { version, dir, file } = await params;
  return pdfjsData(request, { params: Promise.resolve({ version, dir, file }) });
}
