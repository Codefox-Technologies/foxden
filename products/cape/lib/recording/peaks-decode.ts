/**
 * The browser's side of `encodePeaks` (atob, no Buffer), on its own so a
 * client component can import it without pulling `peaks.ts` — whose
 * `Buffer` reference makes the bundler ship a Buffer polyfill (~12 KB gzip)
 * into the console's first load.
 */
export function decodePeaks(base64: string): Int8Array {
  const raw = atob(base64), out = new Int8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = (raw.charCodeAt(i) << 24) >> 24;
  return out;
}
