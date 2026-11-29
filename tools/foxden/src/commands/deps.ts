/**
 * The seams every command that operates a box takes from its caller. Seven of
 * them were declared once per command: same names, same meaning, eight
 * different comments: so what `platform` or `env` is for depended on which
 * file you read it in. One declaration; a command adds its own seams beside
 * this and re-states a field only where it means something different (logs'
 * `fs`, which only product auto-detection touches).
 */
import type { Ask } from "../term/ask.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";

export interface OperateDeps {
  runner?: CommandRunner;
  fs?: FsPort;
  /** Test seam: the prompts. */
  ask?: Ask;
  /** Forces the interactive path on or off (defaults to the terminal). */
  interactive?: boolean;
  /** Pre-`caps` platform spelling, still honoured over `caps.platform`: the
   * laptop refusal and the local opt-in. */
  platform?: string;
  /** Env this run sees; threaded from `main`, never the process (plan §10b).
   * A command that cannot run without one narrows this to `env: Env`. */
  env?: Env;
  /** The terminal, resolved once in `main` (plan §10b), or pinned by a test
   * that needs a live tier bun's stdout cannot give it. */
  caps?: Capabilities;
}
