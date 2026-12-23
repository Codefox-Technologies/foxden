import { encode } from "uqr";

/** Client-safe. */

export function qrModules(text: string): boolean[][] {
  return encode(text, { ecc: "M", border: 0 }).data;
}

/** With `qr=1`, so an opening from it counts as a scan. */
export function qrAddress(shortAddress: string): string {
  const url = new URL(shortAddress);
  url.searchParams.set("qr", "1");
  return url.toString();
}

