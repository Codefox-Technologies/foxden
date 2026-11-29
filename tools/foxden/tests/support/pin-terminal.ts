/**
 * Pin the terminal the test suite believes it is running in.
 * Round 6 found the gate red at 1503/45 in a container and green on a developer's
 * machine, at the same commit. Not a bug: many tests assert on foxden's *unicode*
 * output (`→`, `—`, `⚠`) while `note()`/`help()` resolve capabilities from the real
 * `process.env`, and on a Linux virtual console (`TERM=linux`) with no UTF-8 locale
 * stated, `resolveCapabilities` correctly degrades to ASCII (the fourth rendering
 * tier in `src/term/capabilities.ts`). CI is green only by accident: `ubuntu-latest`
 * leaves `TERM` unset, so the `term === "linux"` branch never fires there. Same trap
 * AGENTS.md documents for `platform`, one layer down; same fix — state the input.
 * A test that wants the ASCII tier asks for it explicitly, with `--ascii`,
 * `FOXDEN_ASCII`, `TERM=dumb`, or an `env` record passed straight to
 * `resolveCapabilities` — none of which this file touches.
 */
process.env.TERM = "xterm-256color";
process.env.LANG = "C.UTF-8";
delete process.env.LC_ALL;
delete process.env.LC_CTYPE;

/**
 * Pin whether there is a terminal at all — same reason, one layer up.
 * The suite is written against the shape CI runs in, stdio on pipes; a developer
 * who types `bun test` in a terminal hands the same code three live TTYs instead.
 * `processCapabilities` then reports the interactive tier, so every test that lets
 * capabilities fall through to the process takes the interactive branch — several
 * of them by waiting five seconds for an answer to a prompt nobody can see.
 * Measured 2026-09-07 at this commit: 2548 pass / 0 fail on a pipe, 2431 / 117
 * under `script -q /dev/null bun test` on the same Mac.
 *
 * `columns`/`rows` go with it: on a pipe they are undefined and capabilities falls
 * back to 80, the width every layout assertion is written at.
 *
 * A test that wants the interactive tier states it — `resolveCapabilities({ …,
 * isTTY: true })`, or its own `Object.defineProperty(process.stdin, "isTTY", …)`
 * with a restore, as `connect.test.ts` and `json-caps.test.ts` already do. Those
 * keep working: this only moves the value they restore *to* off whichever terminal
 * the developer happened to be sitting at.
 */
for (const stream of [process.stdin, process.stdout, process.stderr]) {
  Object.defineProperty(stream, "isTTY", { value: false, configurable: true, writable: true });
}
for (const key of ["columns", "rows"] as const) {
  Object.defineProperty(process.stdout, key, { value: undefined, configurable: true, writable: true });
}
