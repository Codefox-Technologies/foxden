import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * pdf.js' own data, served by Library to the previews (`components/files/PdfPages.tsx`): the standard
 * fonts a PDF names without embedding, so a page reads the same on every machine instead of in the
 * reader's system fonts; the Adobe CMaps; the ICC profiles; and the image decoders' wasm. Only those
 * four folders of the installed pdfjs-dist, only a plain file name of a kind they hold, and only at the
 * installed version, so a reply can be cached for good. These are the library's public files, as its
 * scripts are, so no session is asked for. Nothing is fetched from anywhere else.
 */
const ROOT = path.join(process.cwd(), "node_modules", "pdfjs-dist");
const DIRS = new Set(["standard_fonts", "cmaps", "iccs", "wasm"]);
const TYPES: Readonly<Record<string, string>> = {
  pfb: "application/octet-stream",
  ttf: "font/ttf",
  bcmap: "application/octet-stream",
  icc: "application/vnd.iccprofile",
  wasm: "application/wasm",
};

let installed: Promise<string> | undefined;
const installedVersion = () => (installed ??= readFile(path.join(ROOT, "package.json"), "utf8").then((s) => String(JSON.parse(s).version)));

const notFound = () => new Response("Not found", { status: 404 });

export async function GET(_req: Request, { params }: { params: Promise<{ version: string; dir: string; file: string }> }): Promise<Response> {
  const { version, dir, file } = await params;
  const type = TYPES[/\.([a-z]+)$/.exec(file)?.[1] ?? ""];
  if (!DIRS.has(dir) || !type || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file) || version !== (await installedVersion())) return notFound();
  try {
    const bytes = await readFile(path.join(ROOT, dir, file));
    return new Response(new Uint8Array(bytes), {
      headers: { "Content-Type": type, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return notFound();
  }
}
