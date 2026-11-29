/**
 * `foxden try`: the free Foxden playground, before installing anything: Arctic
 * and Corsac on Codefox's own server, each person in a space of their own,
 * signed in with Google through Cloud.
 * It prints the address and, with a desktop, opens it. Nothing is sent, saved or
 * installed; it needs no box, no sign-in and no network of its own.
 */
import type { CommandRunner } from "../ports/runner.ts";
import { LocalRunner } from "../adapters/local-runner.ts";
import { processCapabilities, type Capabilities } from "../term/capabilities.ts";
import { emitJson, failJson } from "../term/json.ts";
import { paint } from "../term/render.ts";
import { emitHelp, flagFailure, wantsJson } from "../term/usage.ts";
import { splitTarget } from "../target.ts";
import { defaultStreams } from "../term/streams.ts";

/** Where the playground answers. */
export const PLAYGROUND_URL = "https://playground.codefox.ai";

const USAGE = "foxden try: usage: foxden try [--no-browser] [--json]";

const HELP = [
  USAGE,
  "",
  "Options",
  "  --no-browser   print the address instead of opening it",
  "  --json         one JSON document on stdout: {\"url\": ...}",
  "",
  "Examples",
  "  foxden try                open the playground in your browser",
  "  foxden try --no-browser   just print its address",
  "",
  "What it does",
  "  Opens the Foxden playground: Arctic (meeting notes) and Corsac",
  "  (signatures), free, on Codefox's own server. Sign in with Google and",
  "  you get a space of your own; nobody else sees what you make there.",
  "  Everything in it is deleted after 14 days, Corsac sends signing",
  "  requests only to your own address, and there is one notetaker at a",
  "  time and a daily limit on AI. Nothing is installed or saved here.",
  "",
  "  For your own team, on your own server: `foxden init`.",
].join("\n");

export interface TryDeps {
  runner?: CommandRunner;
  env?: Record<string, string | undefined>;
  caps?: Capabilities;
  /** Where the human report goes; stdout by default. */
  write?: (s: string) => void;
}

export async function run(args: string[], deps: TryDeps = {}): Promise<number> {
  const env = deps.env ?? {};
  const caps = deps.caps ?? processCapabilities(args, env);
  const write = deps.write ?? defaultStreams().out;
  const json = wantsJson(args);
  if (args.includes("--help") || args.includes("-h")) return emitHelp(args, "try", HELP, caps);
  const badFlag = flagFailure("foxden try", args, caps, { boolean: ["--no-browser"], positionals: 0 });
  if (badFlag !== null) return badFlag;
  if (splitTarget(args).host !== undefined) {
    return failJson(json,
      "foxden try: --host means nothing here: the playground is Codefox's server, not yours.\n" +
        "  → foxden try   the same, without --host", { caps });
  }
  if (json) {
    emitJson({ url: PLAYGROUND_URL });
    return 0;
  }
  write(
    [
      "The Foxden playground: Arctic and Corsac, free, in a space of your own.",
      "",
      `  ${paint(caps, PLAYGROUND_URL, "accent")}`,
      "",
      "Sign in with Google. Everything there is deleted after 14 days, and",
      "Corsac sends signing requests only to your own address.",
      "",
    ].join("\n"),
  );
  // A desktop gets the page; a server or a script gets the line above. Failure is never an error.
  const desktop = caps.platform === "darwin" || caps.platform === "win32" || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
  if (!args.includes("--no-browser") && caps.interactive && desktop) {
    const runner = deps.runner ?? new LocalRunner(env);
    const argv = caps.platform === "darwin" ? ["open", "--", PLAYGROUND_URL]
      : caps.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", PLAYGROUND_URL]
      : ["xdg-open", PLAYGROUND_URL];
    await runner.run(argv, { timeoutMs: 5_000 }).catch(() => {});
  }
  return 0;
}
