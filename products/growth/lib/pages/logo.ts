import { createHash } from "node:crypto";
import { workspaceBrand } from "@/lib/settings/workspace";

/**
 * A copy held in memory and served from the page's own address, so a visitor's browser asks nobody but the page's own
 * host for anything. Admin is never on a visitor's path: the copy is fetched behind the reader. Only a PNG, JPEG or
 * WebP by its first bytes is kept, from the one address the profile gave.
 */

const MAX = 256 * 1024;
const TYPES: Record<string, (b: Uint8Array) => boolean> = {
  "image/png": (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/webp": (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
};

export interface HeldLogo {
  from: string;
  type: string;
  bytes: Uint8Array;
  tag: string;
}

let held: HeldLogo | null = null;
let fetching: Promise<void> | null = null;

export function logoType(bytes: Uint8Array): string | null {
  return Object.entries(TYPES).find(([, is]) => is(bytes))?.[0] ?? null;
}

/** Whatever goes wrong, a page keeps showing the name. */
function warm(from: string, fetchImpl: typeof fetch): void {
  fetching ??= (async () => {
    const res = await fetchImpl(from, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    if (res.status !== 200) return;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const type = bytes.byteLength <= MAX ? logoType(bytes) : null;
    if (!type) return;
    held = { from, type, bytes, tag: createHash("sha256").update(bytes).digest("hex").slice(0, 16) };
  })()
    .catch(() => undefined)
    .finally(() => {
      fetching = null;
    });
}

/** The logo Growth holds for the company's current brand, or null (no logo, or not fetched yet: fetching starts). */
export function heldLogo(fetchImpl: typeof fetch = fetch): HeldLogo | null {
  const from = workspaceBrand()?.logoUrl ?? null;
  if (!from) return null;
  if (held?.from === from) return held;
  warm(from, fetchImpl);
  return null;
}

/** Where a page shows the logo, at its own address, or null while there is none to show. */
export function pageLogoPath(): string | null {
  const logo = heldLogo();
  return logo ? `/api/public/logo?v=${logo.tag}` : null;
}

export async function logoSettled(): Promise<void> {
  await fetching;
}
export function forgetLogo(): void {
  held = null;
}
