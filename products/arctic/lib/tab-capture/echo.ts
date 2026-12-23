export interface Heard {
  start: number;
  end: number;
  text: string;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

const pairs = (said: readonly string[]) => said.slice(1).map((w, i) => `${said[i]} ${w}`);

/**
 * Pairs of words, not words: "I think so" shares words with any conversation. Under three words it is never an
 * echo, because losing a real "yes, please" is worse than keeping a repeated one.
 */
export function isEcho(mic: Heard, tab: readonly Heard[]): boolean {
  const said = pairs(words(mic.text));
  if (said.length < 2) return false;
  const around = new Set(
    tab.filter((l) => l.start < mic.end + 1 && l.end > mic.start - 1).flatMap((l) => pairs(words(l.text))),
  );
  return said.filter((p) => around.has(p)).length / said.length >= 0.6;
}
