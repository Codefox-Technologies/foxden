/** The wizard's terminal for the unit tests: an interactive, colourless, unicode Linux TTY, 80 columns. */
import type { Capabilities } from "../../src/term/capabilities.ts";

export const CAPS_INTERACTIVE: Capabilities = {
  columns: 80,
  interactive: true,
  color: "none",
  unicode: true,
  fox: false,
  json: false,
  quiet: false,
  yes: false,
  rows: null,
  stderrIsTTY: true,
  stdinIsTTY: true,
  platform: "linux",
  arch: "x64",
};

export const CAPS_NON_INTERACTIVE: Capabilities = { ...CAPS_INTERACTIVE, interactive: false };
