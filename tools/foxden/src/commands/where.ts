/**
 * Which server is this for? Asked of a person who typed a command that works on a server and has none yet; the one
 * place that question lives. On a machine that is plainly a server itself there is nothing to ask.
 */
import { hostname as osHostname } from "node:os";
import { cloudDir } from "../cloud/workspace.ts";
import { withSavedConnection } from "../connection.ts";
import { looksLikeServer } from "../local-box.ts";
import { RealFs, type FsPort } from "../ports/fs.ts";
import { splitTarget } from "../target.ts";
import { cancelled, clackAsk, type Ask, type Choice } from "../term/ask.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";
import { LOCAL_OPT_IN_VAR } from "./laptop.ts";

export interface WhereInput {
  caps: Capabilities;
  env: Env;
  /** The command's own words. */
  args: readonly string[];
  /** Runs `foxden <words…>`. */
  dispatch: (words: string[]) => Promise<number>;
  /** The command is about to install: a server rented here was sized for its apps, and the demo is an answer too. */
  forInstall: boolean;
  ask?: Ask;
  fs?: FsPort;
  hostname?: () => string;
}

/** The environment and words to go on with, or the exit code to stop with. */
export type Chosen = { env: Env; args: string[] } | { code: number };

export async function chooseServer(input: WhereInput): Promise<Chosen> {
  const { caps, env, args, forInstall } = input;
  const fs = input.fs ?? new RealFs();
  const here = { env: { ...env, [LOCAL_OPT_IN_VAR]: "1" }, args: [...args] };
  // `FOXDEN_LOCAL=0` is somebody saying this machine is not the one: it is not offered.
  const couldBeHere = caps.platform === "linux" && env[LOCAL_OPT_IN_VAR] === undefined;
  if (couldBeHere && (await looksLikeServer(env, caps.platform, fs))) return here;

  const options: Choice[] = [
    ...(couldBeHere ? [{ value: "here", label: `This machine (${(input.hostname ?? osHostname)()})`, hint: "if it is the server" }] : []),
    { value: "have", label: "A server I already have", hint: "you need its address, like root@203.0.113.7" },
    { value: "rent", label: "A new one", hint: "rent it now, in your own cloud account" },
    ...(forInstall ? [{ value: "demo", label: "None yet: show me the demo", hint: "opens in your browser, nothing is installed" }] : []),
  ];
  const picked = await (input.ask ?? clackAsk).select({
    message: forInstall ? "Foxden runs on a server. Which one?" : "Which server is this for?",
    options,
  });
  if (cancelled(picked)) return { code: 130 };
  if (picked === "here") return here;
  if (picked === "demo") return { code: await input.dispatch(["try"]) };
  const switches = args.filter((a) => a === "--offline" || a === "--no-anim");
  if (picked === "have") {
    const code = await (await import("./connect.ts")).run(switches, { caps, env, fs, thenRuns: true });
    return code === 0 ? { env, args: await withSavedConnection(args, fs, env, caps) } : { code };
  }
  const startedAt = new Date().toISOString();
  const products = forInstall ? (await import("./install.ts")).productsNamed(args) : [];
  const { rentForConnect } = await import("./cloud.ts");
  const code = await rentForConnect({ caps, env, fs, args: [...switches, ...products], next: forInstall ? "init" : "say" });
  if (code !== 0) return { code };
  const onServer = await withSavedConnection(args, fs, env, caps);
  const host = splitTarget(onServer).host;
  const cloud = cloudDir(env);
  if (!forInstall || host === undefined || cloud === null) return { env, args: onServer };
  // It was sized for the apps chosen while renting: those are installed, not asked again.
  const { answersFromRent } = await import("./init/apply.ts");
  return { env, args: await answersFromRent(onServer, fs, cloud, host, startedAt, env) };
}
