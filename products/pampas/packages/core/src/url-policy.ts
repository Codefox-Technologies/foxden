export function checkUrl(u: string, dev: boolean): string | null {
  if (u.length > 2048) return "url_too_long";
  let parsed: URL;
  try { parsed = new URL(u); } catch { return "url_invalid"; }
  if (parsed.protocol !== "https:" && !(dev && parsed.protocol === "http:")) return "url_scheme";
  if (parsed.username || parsed.password) return "url_credentials";
  return null;
}

/** An image Pampas stored itself: the same-origin path the upload route returns. */
const ASSET_PATH = /^\/api\/public\/assets\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(png|jpe?g|webp|gif)$/;

/** checkUrl for an image setting, which also takes an uploaded asset's path (absolutized where the form is served). */
export function checkImageUrl(u: string, dev: boolean): string | null {
  return ASSET_PATH.test(u) ? null : checkUrl(u, dev);
}
