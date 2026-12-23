/** Light or dark: what the fox is drawn for. */
import type { Theme } from "../fox/emit.ts";

/** `--theme dark|light` in either spelling, else null. `--light` is the older alias and stays. */
export function themeFlag(argv: readonly string[]): Theme | null {
  if (argv.includes("--light")) return "light";
  for (const [i, arg] of argv.entries()) {
    const value = arg === "--theme" ? argv[i + 1] : arg.startsWith("--theme=") ? arg.slice(8) : undefined;
    if (value === "light" || value === "dark") return value;
  }
  return null;
}

/** The theme: `--theme`, else COLORFGBG's background, else dark. Cheap and non-hanging (no OSC 11 query). */
export function themeOf(argv: readonly string[], env: Record<string, string | undefined>): Theme {
  const asked = themeFlag(argv);
  if (asked) return asked;
  const fg = env.COLORFGBG;
  if (fg) {
    const bg = Number(fg.split(";").pop());
    if (bg === 7 || bg === 15) return "light";
  }
  return "dark";
}
