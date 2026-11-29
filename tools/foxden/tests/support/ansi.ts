/** The escape-byte patterns a rendered frame is read with, and the one way a test drops colour. */

/** Colour only. */
export const SGR = /\x1b\[[0-9;]*m/g;
/** Any CSI that is not a colour: cursor movement, erase, hide/show. */
export const CURSOR_BYTES = /\x1b\[[0-9;?]*[^0-9;?m]/;

/** `s` without its colour. */
export const stripSgr = (s: string): string => s.replace(SGR, "");
/** Captured lines joined with newlines, without their colour. */
export const plainLines = (lines: string[]): string => stripSgr(lines.join("\n"));
