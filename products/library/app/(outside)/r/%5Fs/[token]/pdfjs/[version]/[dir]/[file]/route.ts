import { GET as pdfjsData } from "@/app/api/pdfjs/[version]/[dir]/[file]/route";

/**
 * PDF.js' own data for a shared PDF's preview, on the rooms' origin, which serves nothing under /api/
 * (lib/outside/host.ts): the same public files app/api/pdfjs serves, under the link's own path.
 */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ token: string; version: string; dir: string; file: string }> }): Promise<Response> {
  const { version, dir, file } = await params;
  return pdfjsData(request, { params: Promise.resolve({ version, dir, file }) });
}
