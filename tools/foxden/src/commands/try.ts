/**
 * `foxden try`: the free Foxden playground, before installing anything: every
 * app, connected, on Codefox's own server, running one made-up company
 * (Larkmoor Supply Co.) that every visitor shares. "Enter the demo" lets you
 * in with no sign-up, and the whole company is wiped and seeded again every
 * night.
 * It prints the address and the line that connects an agent and, with a
 * desktop, opens the page. Nothing is sent, saved or installed; it needs no
 * box, no sign-in and no network of its own.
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

/** Where an agent connects to it: the playground's own Admin gateway. */
export const PLAYGROUND_MCP_URL = "https://admin.playground.codefox.ai/api/suite/mcp";

/** The line that connects Claude Code, cut where a shell takes it back together. */
const AGENT_LINES = [
  "claude mcp add --transport http foxden-playground \\",
  `  ${PLAYGROUND_MCP_URL}`,
];

const USAGE = "foxden try: usage: foxden try [--no-browser] [--json]";

const HELP = [
  USAGE,
  "",
  "Options",
  "  --no-browser   print the address instead of opening it",
  "  --json         one JSON document on stdout: {\"url\": ..., \"mcp\": ...}",
  "",
  "Examples",
  "  foxden try                open the playground in your browser",
  "  foxden try --no-browser   just print its address",
  "",
  "What it does",
  "  Opens the Foxden playground: every app, connected, free, on Codefox's",
  "  own server. Press Enter the demo, with no sign-up, and you are inside",
  "  Larkmoor Supply Co., a made-up company whose deals, calls, contracts,",
  "  forms, support chats, handbook and phone lines are already in. Arctic",
  "  joins Meet, Zoom and Teams calls and writes them up; here a week of",
  "  Larkmoor's calls is waiting.",
  "",
  "  Break anything: no email leaves the demo. Everyone shares the same",
  "  company, so keep anything real out of it. It is wiped and seeded again",
  "  every night. Nothing is installed or saved on this machine.",
  "",
  "  Your agent works there too. Connect it, press Enter the demo, then",
  "  Allow access:",
  ...AGENT_LINES.map((line) => `    ${line}`),
  "  Connect again after the nightly wipe.",
  "",
  "  For your own team, on your own server: `foxden install`.",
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
    emitJson({ url: PLAYGROUND_URL, mcp: PLAYGROUND_MCP_URL });
    return 0;
  }
  write(
    [
      "The Foxden playground: every app, one made-up company, free.",
      "",
      `  ${paint(caps, PLAYGROUND_URL, "accent")}`,
      "",
      "Press Enter the demo. No sign-up: you are inside Larkmoor Supply Co.,",
      "with its deals, calls, contracts, forms and support chats already in.",
      "Break anything: no email leaves the demo. It is shared by everyone and",
      "fresh every night, so keep anything real out of it.",
      "",
      "Connect your agent, then press Enter the demo and Allow access:",
      "",
      ...AGENT_LINES.map((line) => `  ${line}`),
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
