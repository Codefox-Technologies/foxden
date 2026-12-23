/**
 * `foxden install [app…]`: puts Foxden on a server, or adds an app to one that has it. With no app named it asks what is
 * needed. The work is `init/`'s; this reads the words. Three flags only look: `--list`, `--answers` and `--template`.
 */
import { appIds, wordsAt } from "../app-words.ts";
import { ADMIN_APP_ID } from "../catalog.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { failJson } from "../term/json.ts";
import { emitHelp, GLOBAL_FLAGS, wantsHelp, wantsJson } from "../term/usage.ts";
import { HELP } from "./init/help.ts";
import { STEPS } from "./init/steps.ts";

const VALUED: ReadonlySet<string> = new Set([
  ...GLOBAL_FLAGS.valued, "--products", "--tier", "--tls-mode", "--install-dir", "--config", "--env-file", ...STEPS.map((s) => s.flag),
]);

/** `--products` for the apps named as words or with the flag, or nothing: what a server is sized for before there is one. */
export function productsNamed(args: readonly string[]): string[] {
  const named = appIds(wordsAt(args, VALUED).map((i) => args[i]!));
  if ("ids" in named && named.ids.length > 0) return ["--products", [...new Set([...named.ids, ADMIN_APP_ID])].join(",")];
  const at = args.indexOf("--products");
  return at === -1 || args[at + 1] === undefined ? [] : ["--products", args[at + 1]!];
}

export async function run(args: string[], deps: { caps: Capabilities; env: Env }): Promise<number> {
  const { caps } = deps;
  if (wantsHelp(args)) return emitHelp(args, "install", HELP, caps);
  const words = wordsAt(args, VALUED);
  const named = appIds(words.map((i) => args[i]!));
  if ("problem" in named) return failJson(wantsJson(args), `foxden install: ${named.problem}`, { caps });
  const rest = args.filter((_, i) => !words.includes(i));
  if (rest.includes("--list")) {
    return (await import("./list.ts")).run([...named.ids, ...rest.filter((a) => a !== "--list")], deps);
  }
  const products = named.ids.length > 0 ? ["--products", named.ids.join(","), ...rest] : rest;
  if (rest.includes("--answers") || rest.includes("--template")) {
    return (await import("./env.ts")).run(products.filter((a) => a !== "--answers"), deps);
  }
  return (await import("./init/index.ts")).run(products, { ...deps, picked: named.ids.length > 0 });
}
