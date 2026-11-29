/**
 * `foxden completion <shell>`: print the tab-completion script for bash, zsh
 * or fish. The script asks the binary on every tab (`foxden __complete`, routed
 * in `main.ts`), so what it offers is always this build's commands and flags
 * and this machine's saved boxes. It writes nothing: the operator redirects it
 * where their shell looks, as `gh completion` and `kubectl completion` do.
 */
import { completionScript, SHELLS, type Shell } from "../completion.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { emitJson, failJson } from "../term/json.ts";
import { defaultStreams } from "../term/streams.ts";
import { emitHelp, flagFailure, wantsHelp, wantsJson } from "../term/usage.ts";

const USAGE = [
  "foxden completion: usage: foxden completion bash|zsh|fish",
  "  foxden completion bash > ~/.local/share/bash-completion/completions/foxden",
  '  foxden completion zsh  > "${fpath[1]}/_foxden"       then restart the shell',
  "  foxden completion fish > ~/.config/fish/completions/foxden.fish",
  "",
  "Tab then completes commands, their verbs and flags, product ids, saved box",
  "names (--box, connect use, connect forget) and file paths where a flag",
  "takes one.",
].join("\n");

export async function run(args: string[], deps: { caps: Capabilities; write?: (s: string) => void }): Promise<number> {
  const { caps } = deps;
  if (wantsHelp(args)) return emitHelp(args, "completion", USAGE, caps);
  const badFlag = flagFailure("foxden completion", args, caps, { positionals: 1 });
  if (badFlag !== null) return badFlag;
  const shell = args.find((a) => !a.startsWith("-"));
  if (shell === undefined || !(SHELLS as readonly string[]).includes(shell)) {
    return failJson(
      wantsJson(args),
      `foxden completion: ${shell === undefined ? "which shell?" : `no completion for "${shell}"`} (bash, zsh or fish).\n` +
        "  → foxden completion bash   (or zsh, or fish)",
      { caps },
    );
  }
  const script = completionScript(shell as Shell);
  if (wantsJson(args)) {
    emitJson({ shell, script });
    return 0;
  }
  (deps.write ?? defaultStreams().out)(script);
  return 0;
}
