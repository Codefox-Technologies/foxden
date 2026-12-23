import sharp from "sharp";
import { qrModulesPath } from "@/packages/brand/react/qr-path";
import { qrModules } from "./qr-modules";

export { qrAddress, qrModules } from "./qr-modules";

/**
 * QR codes made on Growth's own server: nothing is kept or fetched, and the same address always gives the same file,
 * byte for byte. A short link's code carries `?qr=1`, so `/go/<code>` counts the opening as a scan; the flag never
 * changes where it goes.
 */

export const QUIET = 4;
export const PNG_SIZE = 1024;

export function qrSvg(modules: readonly (readonly boolean[])[]): string {
  const side = modules.length + QUIET * 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${side * 8}" height="${side * 8}" shape-rendering="crispEdges">` +
    `<rect width="${side}" height="${side}" fill="white"/>` +
    `<path fill="black" d="${qrModulesPath(modules, QUIET)}"/></svg>`
  );
}

export async function qrPng(modules: readonly (readonly boolean[])[], size = PNG_SIZE): Promise<Buffer> {
  const density = (72 * size) / ((modules.length + QUIET * 2) * 8);
  return sharp(Buffer.from(qrSvg(modules)), { density })
    .resize(size, size, { kernel: "nearest", fit: "fill" })
    .flatten({ background: "white" })
    .threshold(128)
    .png({ palette: true, colours: 2 })
    .toBuffer();
}

export type QrFormat = "svg" | "png";

export async function qrFile(address: string, format: QrFormat, baseName: string): Promise<{ bytes: Buffer; type: string; fileName: string }> {
  const modules = qrModules(address);
  const fileName = `${baseName.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "code"}-qr.${format}`;
  if (format === "svg") return { bytes: Buffer.from(qrSvg(modules)), type: "image/svg+xml", fileName };
  return { bytes: await qrPng(modules), type: "image/png", fileName };
}

/** Never kept by a cache, and an SVG that runs nothing if opened as a page. */
export function qrResponse(file: { bytes: Buffer; type: string; fileName: string }): Response {
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.type,
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(file.type === "image/svg+xml" ? { "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } : {}),
    },
  });
}

export const qrFormat = (raw: unknown): QrFormat => (raw === "png" ? "png" : "svg");
