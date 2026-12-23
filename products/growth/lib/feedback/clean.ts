/** Not a character: Postgres refuses it in text and jsonb. */
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * UTF-16 units, the browser's count under a field's `maxLength`. Never inside a character: an emoji across the cut
 * goes whole.
 */
export function cutWhole(s: string, max: number): string {
  const whole = s.replace(LONE, "");
  if (whole.length <= max) return whole;
  const cut = whole.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

export function cleanWords(raw: unknown, max = 2000): string {
  if (typeof raw !== "string") return "";
  return cutWhole(
    raw
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      .split("\n")
      .map((l) => l.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    max,
  );
}
