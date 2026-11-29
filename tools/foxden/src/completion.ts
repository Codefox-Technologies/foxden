/**
 * Tab completion, the way `gcloud`, `az` and `gh` do it: the shell script is a
 * few lines that ask the binary (`foxden __complete <words…>`), so commands,
 * flags, verbs, product ids and saved box names are always this build's: no
 * table to regenerate, nothing to drift. Everything here is pure; `main.ts`
 * gathers the facts (each command's flags come from its own `--help`).
 */

/** Printed alone, it tells the shell to complete file names instead. */
export const FILES = ":files";

/** Flags whose value is a path: the shell's own file completion does better than any list. */
const PATH_FLAGS = new Set([
  "--identity",
  "-i",
  "--env-file",
  "--config",
  "--credentials-file",
  "--resend-key-file",
  "--registry-token-file",
  "--ssh-key",
  "--out",
  "--install-dir",
]);

export interface CompletionFacts {
  /** Every command word, in `--help` order. */
  commands: readonly string[];
  /** Flags every command takes. */
  globalFlags: readonly string[];
  /** Flags that take a value: so the word after one is that value, not a command. */
  valuedFlags: readonly string[];
  /** The command's verbs (`config set`), empty for none. */
  subcommands: (command: string) => readonly string[];
  /** The command's own flags, read off its help. Asked only once a command is typed. */
  flagsFor: (command: string) => Promise<readonly string[]>;
  products: readonly string[];
  boxes: readonly string[];
  hosts: readonly string[];
  providers: readonly string[];
}

/** The values a valued flag takes, `FILES` for a path, or null when nothing useful can be offered. */
function valuesFor(flag: string, facts: CompletionFacts): readonly string[] | typeof FILES | null {
  if (PATH_FLAGS.has(flag)) return FILES;
  switch (flag) {
    case "--product":
      return facts.products;
    case "--box":
      return facts.boxes;
    case "--host":
      return facts.hosts;
    case "--provider":
      return facts.providers;
    case "--auto":
      return ["on", "off", "status"];
    case "--theme":
      return ["dark", "light"];
    default:
      return null;
  }
}

/**
 * The candidates for the last word of `words` (everything after `foxden`, the
 * last one being the word under the cursor, possibly ""). One per line, already
 * filtered by that prefix; `[FILES]` hands the word to the shell.
 */
export async function complete(words: readonly string[], facts: CompletionFacts): Promise<string[]> {
  const current = words.at(-1) ?? "";
  const before = words.slice(0, -1);
  const valued = new Set([...facts.valuedFlags, ...PATH_FLAGS, "--provider", "--auto"]);
  const prev = before.at(-1);
  // `--flag=value` is one word to us, two to bash's word splitting; either way the value comes first.
  if (prev !== undefined && valued.has(prev)) {
    const values = valuesFor(prev, facts);
    if (values === FILES) return [FILES];
    return values === null ? [] : values.filter((v) => v.startsWith(current));
  }
  // The positionals so far: words that are not flags and not a flag's value.
  const positionals: string[] = [];
  for (let i = 0; i < before.length; i++) {
    const word = before[i]!;
    if (word.startsWith("-")) {
      if (valued.has(word) && !word.includes("=")) i++;
      continue;
    }
    positionals.push(word);
  }
  const command = positionals[0];
  if (command === undefined) {
    if (current.startsWith("-")) return [...facts.globalFlags, "--version"].filter((f) => f.startsWith(current));
    return [...facts.commands, "help"].filter((c) => c.startsWith(current));
  }
  if (command === "help") return positionals.length === 1 ? facts.commands.filter((c) => c.startsWith(current)) : [];
  if (!facts.commands.includes(command)) return [];
  if (current.startsWith("-")) {
    const own = await facts.flagsFor(command);
    return [...new Set([...own, ...facts.globalFlags])].filter((f) => f.startsWith(current)).sort();
  }
  const verbs = facts.subcommands(command);
  if (verbs.length > 0 && positionals.length === 1) return verbs.filter((v) => v.startsWith(current));
  // Positionals a command takes by name.
  // `connect use <box>` / `connect forget <box>`: the aliases `use` and `disconnect` are not offered as commands at all.
  if (positionals.length === 2 && command === "connect" && (positionals[1] === "use" || positionals[1] === "forget")) {
    return facts.boxes.filter((b) => b.startsWith(current));
  }
  if (positionals.length === 1 && command === "list") return facts.products.filter((p) => p.startsWith(current));
  if (command === "completion" && positionals.length === 1) return SHELLS.filter((s) => s.startsWith(current));
  return [];
}

/** The flags a command's usage text names: `--watch`, `-J`, on the lines about that command. */
export function flagsInUsage(command: string, usage: string): string[] {
  const found = new Set<string>();
  for (const line of usage.split("\n")) {
    // A line that shows another command (`foxden self-update --check` in version's) is a pointer, not a flag of this one.
    const shown = [...line.matchAll(/foxden ([a-z][a-z-]*)/g)].map((m) => m[1]);
    if (shown.length > 0 && !shown.includes(command)) continue;
    for (const m of line.matchAll(/(?<![\w-])(--[a-z][a-z0-9-]*|-[a-zA-Z])(?![\w-])/g)) found.add(m[1]!);
  }
  return [...found].sort();
}

export const SHELLS = ["bash", "zsh", "fish"] as const;
export type Shell = (typeof SHELLS)[number];

/** The script `foxden completion <shell>` prints. Each asks the binary on every tab; nothing is cached. */
export function completionScript(shell: Shell): string {
  switch (shell) {
    case "bash":
      return [
        "# foxden tab completion for bash. Load it with:",
        "#   foxden completion bash > ~/.local/share/bash-completion/completions/foxden",
        "_foxden() {",
        "  local cur=\"${COMP_WORDS[COMP_CWORD]}\" IFS=$'\\n' out",
        "  out=$(foxden __complete \"${COMP_WORDS[@]:1:COMP_CWORD}\" 2>/dev/null) || return",
        `  if [ "$out" = "${FILES}" ]; then COMPREPLY=($(compgen -f -- "$cur")); else COMPREPLY=($(compgen -W "$out" -- "$cur")); fi`,
        "}",
        "complete -o default -F _foxden foxden",
        "",
      ].join("\n");
    case "zsh":
      return [
        "#compdef foxden",
        "# foxden tab completion for zsh. Load it with:",
        '#   foxden completion zsh > "${fpath[1]}/_foxden"   (then: compinit)',
        "_foxden() {",
        "  local -a c",
        '  c=("${(@f)$(foxden __complete "${(@)words[2,CURRENT]}" 2>/dev/null)}")',
        `  if [[ "$c" == "${FILES}" ]]; then _files; else compadd -- $c; fi`,
        "}",
        'if [ "$funcstack[1]" = "_foxden" ]; then _foxden "$@"; else compdef _foxden foxden; fi',
        "",
      ].join("\n");
    case "fish":
      return [
        "# foxden tab completion for fish. Load it with:",
        "#   foxden completion fish > ~/.config/fish/completions/foxden.fish",
        "function __foxden_complete",
        "    set -l words (commandline -opc) (commandline -ct)",
        "    set -e words[1]",
        "    set -l out (foxden __complete $words 2>/dev/null)",
        `    if test "$out" = "${FILES}"`,
        "        __fish_complete_path (commandline -ct)",
        "    else",
        "        printf '%s\\n' $out",
        "    end",
        "end",
        "complete -c foxden -f -a '(__foxden_complete)'",
        "",
      ].join("\n");
  }
}
