/** `foxden assistant`: connects Claude, Cursor or another assistant to the apps, through Admin. The work is `mcp.ts`'s;
 * this gives its verbs the words a person uses. */
import type { Capabilities, Env } from "../term/capabilities.ts";
import { emitHelp, wantsHelp } from "../term/usage.ts";
import { wordsAt } from "../app-words.ts";
import { run as mcp } from "./mcp.ts";

const HELP = [
  "foxden assistant: usage: foxden assistant [add | status | remove] [--client <name>] [--dry-run]",
  "",
  "Lets Claude, Cursor, Codex or another assistant work in your apps as you, with exactly the access you have. One sign-in in the browser covers every app. It is the assistant on THIS computer that is connected.",
  "",
  "  foxden assistant                    find the assistants here, and pick which to connect",
  "  foxden assistant add                connect Claude Code",
  "  foxden assistant add --client cursor,codex",
  "                                      connect others: claude-code, claude-desktop, cursor, opencode, codex,",
  "                                      auto (every one found here) or manual (show the settings to copy)",
  "  foxden assistant status             what is connected; --probe also asks it to answer",
  "  foxden assistant remove             disconnect it",
  "",
  "Options",
  "  --origin <https://admin...>         Admin's address, when no server of yours is known here",
  "  --ask-each-time                     keep Claude Code asking before each action",
  "  --no-verify                         do not check that it answers",
  "  --all                               remove: also every connection an older foxden made",
  "  --insecure-origin                   accept http://localhost, for development",
  "  --install-dir <dir>                 Admin's folder on the server, when it is not the usual one",
].join("\n");

const VERBS: Readonly<Record<string, string>> = { add: "install", connect: "install" };

export async function run(args: string[], deps: { caps: Capabilities; env: Env }): Promise<number> {
  if (wantsHelp(args)) return emitHelp(args, "assistant", HELP, deps.caps);
  const at = wordsAt(args)[0];
  const verb = at === undefined ? undefined : VERBS[args[at]!];
  return mcp(verb === undefined ? args : [...args.slice(0, at), verb, ...args.slice(at! + 1)], deps);
}
