/** Every word that runs something, new and old. A leaf: a command may not import `main.ts`, whose top-level await would
 * then wait on the command that is waiting on it. */
import { COMMANDS, OLD_WORDS } from "./surface.ts";

export const COMMAND_NAMES: ReadonlySet<string> = new Set([...COMMANDS.map((c) => c.word), ...Object.keys(OLD_WORDS)]);
