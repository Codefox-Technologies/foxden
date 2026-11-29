/**
 * The operator's `$EDITOR`, and nothing else.
 *
 * This is the FOURTH file allowed to spawn a process directly
 * (`scripts/security-check.sh` check 6), and it is here rather than in
 * `commands/config.ts` so the grant covers thirty lines instead of eight
 * hundred. The reason is the same as the other three: an editor OWNS the
 * terminal: it draws a full screen, reads raw keys and restores the cursor:
 * which a piped `CommandRunner` cannot give it. `RunOptions` has no
 * inherit-stdio mode by design (a piped runner is what makes the rest of the
 * suite testable with no VPS, no Docker and no network), so this is not a port
 * that was skipped; it is the case the port cannot express.
 *
 * Two rules it keeps anyway:
 *  - **argv is an array.** `$EDITOR` is a shell-convention string that may
 *    carry flags (`code --wait`, `emacsclient -nw`), so it is split on
 *    whitespace and handed over as words: never through a shell, which would
 *    make `EDITOR='x; rm -rf ~'` a command line rather than a bad editor name.
 *  - **It edits a LOCAL file.** The `.env` is fetched from the box over
 *    `FsPort` and written back the same way; the editor never touches the box,
 *    so no editor's swapfile, backup copy or crash recovery lands next to a
 *    production `.env`.
 */

/** What `config edit` needs, so a test can drive the whole verb with no editor
 * on the machine and no process at all. */
export interface EditorPort {
  /** The words this would run, for the line that tells the operator what is
   * opening. Never executed from this string. */
  argvFor(path: string): string[];
  /** Blocks until the editor exits; resolves with its exit code. */
  edit(path: string): Promise<number>;
}

/** `$VISUAL` beats `$EDITOR` (the convention: VISUAL is the full-screen one),
 * and `vi` is the floor: present on every box foxden installs onto, and named
 * out loud by the caller so nobody is trapped in it wondering. */
export function editorWords(env: Record<string, string | undefined>): { words: string[]; fromEnv: boolean } {
  // `||`, not `??`: an exported-but-empty VISUAL is not a choice, and must not
  // hide a set EDITOR behind vi.
  const raw = env.VISUAL?.trim() || env.EDITOR?.trim() || "";
  if (raw === "") return { words: ["vi"], fromEnv: false };
  return { words: raw.split(/\s+/), fromEnv: true };
}

export class LocalEditor implements EditorPort {
  constructor(private readonly env: Record<string, string | undefined>) {}

  argvFor(path: string): string[] {
    return [...editorWords(this.env).words, path];
  }

  async edit(path: string): Promise<number> {
    const argv = this.argvFor(path);
    // `inherit` on all three: the editor is the terminal for as long as it runs.
    const child = Bun.spawn(argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    return await child.exited;
  }
}
