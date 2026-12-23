/**
 * On its own so a client component need not import `peaks.ts`, whose `Buffer` makes the bundler ship a polyfill into
 * the console's first load.
 */
export function decodePeaks(base64: string): Int8Array {
  const raw = atob(base64), out = new Int8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = (raw.charCodeAt(i) << 24) >> 24;
  return out;
}
