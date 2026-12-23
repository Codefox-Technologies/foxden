/**
 * The words and the one side effect of the credential step in `foxden cloud`: which links a step carries, the
 * argv that opens a page, and the one dim line that says a hidden paste landed. Pure but for `openPage`, which
 * goes through the runner like every other process foxden starts.
 */
import type { CommandRunner } from "../ports/runner.ts";

/** The pages a step names, in order, each once: the step's text keeps them, the walk also puts each on its own line. */
export function stepLinks(step: string): string[] {
  const found = step.match(/https:\/\/[^\s,;)]+/g) ?? [];
  return [...new Set(found.map((u) => u.replace(/[.:]+$/, "")))];
}

/** Whether a desktop is there to open a page on: a Mac and Windows always, Linux when a display is set. */
export function hasDesktop(platform: string, env: Readonly<Record<string, string | undefined>>): boolean {
  return platform === "darwin" || platform === "win32" || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** The argv that opens `url` in the person's browser. `--` guards macOS's `open` only; `xdg-open` rejects it. */
export function openArgv(platform: string, url: string): string[] {
  if (platform === "darwin") return ["open", "--", url];
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", url];
  return ["xdg-open", url];
}

/** Opens a page, and says whether it worked: a missing opener, a non-zero exit and a timeout are all "no". */
export async function openPage(runner: CommandRunner, platform: string, url: string): Promise<boolean> {
  if (!/^https:\/\//.test(url)) return false;
  try {
    const got = await runner.run(openArgv(platform, url), { timeoutMs: 5_000 });
    return got.code === 0;
  } catch {
    return false;
  }
}

/** "got it: 64 characters, ending …a1b2": never more than the last four, and none of a short value. */
export function receipt(value: string): string {
  const tail = value.length >= 16 ? `, ending …${value.slice(-4)}` : "";
  return `got it: ${value.length} characters${tail}`;
}
