/** foxden under `sudo`: `$HOME` is root's, so ssh keys, ssh config, known hosts, saved boxes and the sign-in are
 * all root's. The uid is the caller's to read; nothing here touches the process. */
import { agentMode } from "./agent.ts";
import type { Capabilities, Env } from "./term/capabilities.ts";
import { stripEscapes } from "./term/untrusted.ts";

/** Who ran `sudo`, when this process is root because of it; null otherwise. */
export function sudoUser(env: Env, uid: number | undefined): string | null {
  return uid === 0 && env.SUDO_USER ? env.SUDO_USER : null;
}

/** The line an interactive run under sudo opens with, or null. Never for a machine caller, `--quiet`, or root's own
 * `sudo` (nobody else's keys to miss). */
export function sudoWarning(args: readonly string[], env: Env, uid: number | undefined, caps: Capabilities): string | null {
  const user = sudoUser(env, uid);
  if (user === null || user === "root") return null;
  if (!caps.interactive || caps.json || caps.quiet || agentMode(args, env)) return null;
  return (
    `foxden is running as root through sudo, so it uses root's ssh keys, ssh config and saved servers, ` +
    `not ${stripEscapes(user)}'s. Run it without sudo: when a step needs root, foxden asks for it itself.`
  );
}
