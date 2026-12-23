/**
 * Text that opens with the name starts after the first sentence or colon past it, or straight after the
 * name in a post of one sentence. A repeat's name is read without its "(repeat 2 of 3)". Other text is
 * shown whole.
 */
export function lineBeyondName(text: string, name: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const n = name.replace(/\s*\(repeat \d+ of \d+\)$/i, "").trim().toLowerCase();
  if (!n || !flat.toLowerCase().startsWith(n)) return flat;
  const after = flat.slice(n.length);
  const stop = after.search(/[.:!?](\s|$)/);
  const next = stop < 0 ? "" : after.slice(stop + 1).trim();
  const rest = next || after.replace(/^[\s,.:;!?]+/, "");
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}
