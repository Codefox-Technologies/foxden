/**
 * `foxden admin`: where Admin is, and the link that signs its owner in the first time. The link carries a secret, so it
 * is printed only by this command, asked for by name, and never written anywhere. Without Admin on the server it is each
 * app's own first-account link; an app named after the word gives that one.
 */
import { appIds, wordsAt } from "../app-words.ts";
import { ADMIN_APP_ID, displayWord, plainName } from "../catalog.ts";
import { effectiveValue } from "../env/parse.ts";
import { publicOriginKey } from "../manifest/keys.ts";
import { addressOf } from "../overview.ts";
import { resolveTarget } from "../target.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { emitJson, failJson, help } from "../term/json.ts";
import { paint } from "../term/render.ts";
import { emitHelp, flagFailure, wantsHelp, wantsJson } from "../term/usage.ts";
import { productFlag } from "./resolve-product.ts";
import type { OperateDeps } from "./deps.ts";
import { installedOn, type Installed } from "./domain.ts";
import { refuseOnLaptop } from "./laptop.ts";
import { withRunnerGuard } from "./runner-failure.ts";

const NAME = "foxden admin";

const HELP = [
  "foxden admin: usage: foxden admin [--json]",
  "",
  "Admin's address, where people, sign-in, AI and this server's settings are, and the link that signs you in as its owner when nobody has signed in yet.",
  "",
  "Keep the link to yourself: whoever opens it first is the owner. It stops working once somebody has signed in another way (a link by email, Google or Microsoft).",
].join("\n");

/** An app's first sign-in link, from what its `.env` holds: its address and the token the install made. Null when either
 * is missing. */
export function setupLinkOf(app: Installed): string | null {
  const setup = app.manifest.setupLink;
  const originKey = publicOriginKey(app.manifest);
  if (setup === undefined || originKey === null) return null;
  const origin = addressOf(app);
  const token = effectiveValue(app.env.get(setup.tokenKey) ?? "").trim();
  return origin === null || token === "" ? null : `${origin}${setup.path}${token}`;
}

export async function run(args: string[], deps: OperateDeps & { caps: Capabilities; env: Env }): Promise<number> {
  const { caps } = deps;
  if (wantsHelp(args)) return emitHelp(args, "admin", HELP, caps);
  const badFlag = flagFailure(NAME, args, caps, { positionals: 1 });
  if (badFlag !== null) return badFlag;
  return withRunnerGuard(NAME, args, caps, () => links(args, deps));
}

async function links(args: string[], deps: OperateDeps & { caps: Capabilities; env: Env }): Promise<number> {
  const { caps, env } = deps;
  const json = wantsJson(args);
  const word = wordsAt(args)[0];
  const named = appIds(word === undefined ? [productFlag(args) ?? ""] : [args[word]!]);
  if ("problem" in named) return failJson(json, `${NAME}: ${named.problem}`, { caps });
  const target = resolveTarget(args, env, caps.platform);
  const refused = refuseOnLaptop({ command: NAME, target, injectedRunner: deps.runner !== undefined, json, caps, env });
  if (refused !== null) return refused;
  const installed = await installedOn(deps.fs ?? target.fs);
  const admin = installed.find((p) => p.manifest.id === ADMIN_APP_ID);
  const wanted = named.ids[0];
  // Beside Admin every app signs people in through it, so Admin's link is the one that starts everything. A script that
  // names an app gets that app's.
  const apps =
    wanted !== undefined && (admin === undefined || json)
      ? installed.filter((p) => p.manifest.id === wanted)
      : admin !== undefined
        ? [admin]
        : installed.filter((p) => p.manifest.setupLink !== undefined);
  if (apps.length === 0) {
    const what = wanted === undefined ? "Admin is" : `${plainName(wanted)} is`;
    return failJson(json, `${NAME}: ${what} not installed on this server.\n  → foxden install ${wanted === undefined ? "admin" : displayWord(wanted)}`, { caps, code: 3, extra: { adminInstalled: false } });
  }
  const found = apps.map((app) => ({ product: app.manifest.id, name: plainName(app.manifest.id), address: addressOf(app), link: setupLinkOf(app) }));
  if (json) {
    const first = found[0]!;
    if (first.link === null) return failJson(true, `${NAME}: ${first.name} has no sign-in link: its settings hold no token.\n  → foxden install ${displayWord(first.product)}   makes one, and keeps everything else`, { caps, code: 3, extra: { address: first.address } });
    emitJson({ link: first.link, address: first.address, ...(found.length > 1 || first.product !== ADMIN_APP_ID ? { links: found.map(({ product, link }) => ({ product, link })) } : {}) });
    return 0;
  }
  help(
    found
      .flatMap((f) => [
        `  ${f.name}   ${paint(caps, f.address ?? "no address yet", "url")}`,
        "",
        ...(f.link === null
          ? [paint(caps, `  It has no first sign-in link. foxden install ${displayWord(f.product)} makes one, and keeps everything else.`, "dim")]
          : [
              "  If nobody has signed in yet, open this link to sign in as the owner:",
              `  ${paint(caps, f.link, "accent")}`,
              "",
              paint(caps, "  Keep it to yourself. It stops working once somebody has signed in another way.", "dim"),
            ]),
      ])
      .join("\n"),
    caps,
  );
  return 0;
}
