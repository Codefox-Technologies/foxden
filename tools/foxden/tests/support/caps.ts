/** The two resolved terminals most tests render against: an interactive TTY and a pipe, 80 columns, no env. */
import { resolveCapabilities } from "../../src/term/capabilities.ts";

export const TTY_CAPS = resolveCapabilities({ argv: [], env: {}, isTTY: true });
export const PIPE_CAPS = resolveCapabilities({ argv: [], env: {}, isTTY: false });
