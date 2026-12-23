/** Pure: the browser and the server both read it. */

/** The same file gives the same key. */
export function uploadSourceKey(name: string, sizeBytes: number, lastModified?: string): string {
  return `upload:${name}:${sizeBytes}:${lastModified ?? ""}`;
}

export function titleFromFileName(name: string): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const stripped = base.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/\s+/g, " ").trim();
  return stripped || "Imported recording";
}

/**
 * A device's or Arctic's made-up title ("VID_20231012_143301", "Recording 12"), not a name a person gave. Such
 * a meeting is renamed from its transcript.
 */
export function isPlaceholderTitle(title: string): boolean {
  const t = (title ?? "").trim();
  if (!t || t === "Imported recording" || /^Voice recording\b/i.test(t)) return true;
  if (/^[\d\s_\-.:()+]+$/.test(t)) return true;
  return /^(vid|video|img|mov|pxl|dsc|dji|gopr|rec|recording|record|audio|voice|voice memo|new recording|untitled|screen recording|screencast|clip|capture|meeting|zoom|gmt)[\s_\-.]*[\d\s_\-.:()+]*$/i.test(t);
}

