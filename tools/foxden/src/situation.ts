/**
 * Where the CLI stands, as one struct of facts, and the one judgement made from it.
 *
 * Until now every command that needed to know "is there a box, is anything installed, am I signed in" asked the
 * launcher's probes itself and made its own call. This reads them once, tags every fact with where it came from
 * (`found`, with a short label) or says `unknown`, and `judgeNext` is the single place the next step is decided:
 * the launcher's cursor (`commands/nav.ts nextStep`) and `foxden next` both call it.
 *
 * Read-only: files on this machine and on the box, and the environment. No network, and no command is run beyond
 * what the existing probes already run through the box's own `FsPort`. A fact's value never carries a secret: the AI
 * key is reported by its variable's name and the provider its shape implies, the suite record by its key names.
 *
 * The probes that live in `commands/menu.ts` are imported on demand, as `commands/next.ts` always did: menu.ts
 * imports nav.ts, and nav.ts imports this file.
 */
import { detectAiProvider } from "@codefox/shared/ai/providers.ts";
import { configCandidates, historyCandidates } from "./box-discovery.ts";
import { credentialsPath } from "./auth/credentials.ts";
import { cloudDir, listServers } from "./cloud/workspace.ts";
import { detectAccounts } from "./cloud/detect.ts";
import { RELEASE_PROVIDERS } from "./cloud/providers/index.ts";
import { optedInLocal } from "./commands/laptop.ts";
import { connectionPath, readBoxes } from "./connection.ts";
import { readInstallRecord } from "./install-record.ts";
import type { DoctorSummary } from "./last-verdict.ts";
import { detectLocalBox } from "./local-box.ts";
import type { FsPort } from "./ports/fs.ts";
import { readSshHosts } from "./ssh-config.ts";
import { readSuiteRecord } from "./suite-record.ts";
import type { Capabilities, Env } from "./term/capabilities.ts";
import type { NextState } from "./next-step.ts";

/** One thing the CLI looked for: what it found and where, or that it could not tell. */
export type Fact<T> = { source: "found"; from: string; value: T } | { source: "unknown" };

const found = <T>(from: string, value: T): Fact<T> => ({ source: "found", from, value });
const unknown = { source: "unknown" } as const;

/** A probe that may throw is a fact that is unknown, never a failure of the whole read. */
async function attempt<T>(probe: () => Promise<Fact<T>>): Promise<Fact<T>> {
  try {
    return await probe();
  } catch {
    return unknown;
  }
}

export type MachineRole = "box" | "looks-like-server" | "workstation";

/** A variable that carries an AI key, in the order the suite itself prefers them. */
const AI_KEY_VARIABLES = ["AI_API_KEY", "ANTHROPIC_API_KEY", "FOXDEN_AI_API_KEY", "FOXDEN_ANTHROPIC_API_KEY"] as const;

export interface Situation {
  machine: {
    platform: string;
    /** Linux, and the operator opted in (or foxden installed something here): commands run on this machine. */
    localIsServer: boolean;
    role: Fact<MachineRole>;
  };
  box: {
    /** The box commands run on: the named or saved host, or null. */
    host: string | null;
    /** Boxes `foxden connect` saved on this machine. */
    saved: Fact<{ active: string | null; hosts: string[] }>;
    /** Servers this machine's ssh config and history already know: no cloud CLI is asked. */
    known: Fact<string[]>;
  };
  cloud: {
    /** Accounts this machine is signed in to, per provider foxden rents from. Names only. */
    accounts: Fact<Array<{ provider: string; accounts: string[] }>>;
    /** Servers foxden rented in the operator's account and still tracks. */
    rented: Fact<Array<{ name: string; status: string }>>;
  };
  install: {
    /** Does any product's `.env` exist on the box. */
    installed: Fact<boolean>;
    products: Fact<string[]>;
    /** The management product (Codefox Admin) is installed on the box. */
    admin: Fact<boolean>;
    /** Names of the keys the box's suite record holds, never their values. */
    suiteKeys: Fact<string[]>;
  };
  /** The signed-in email; found with null is "looked, nobody is signed in". */
  signedIn: Fact<string | null>;
  /** An AI key in this environment: which variable, and the provider its shape implies. Never the key. */
  aiKey: Fact<{ variable: string; provider: string | null } | null>;
  verdicts: {
    doctor: Fact<{ summary: DoctorSummary; ageMs: number } | null>;
  };
}

export interface SituationDeps {
  /** This machine's disk. */
  fs: FsPort;
  /** The box's disk: the SSH one for a named host, this machine's for "this box", null when there is no box. */
  boxFs: FsPort | null;
  host: string | null;
  env: Env;
  caps: Capabilities;
}

export async function situation(deps: SituationDeps): Promise<Situation> {
  const { fs, boxFs, host, env, caps } = deps;
  const menu = await import("./commands/menu.ts");
  const localIsServer = menu.localIsServer(caps.platform, env);

  const [role, saved, known, accounts, rented, installFacts, signedIn, verdicts] = await Promise.all([
    attempt(async () => {
      if (caps.platform === "linux" && optedInLocal(env)) return found<MachineRole>("FOXDEN_LOCAL", "box");
      const local = await detectLocalBox(env, caps.platform, fs);
      if (local === "installed") return found<MachineRole>("an install record on this machine", "box");
      if (local === "server") return found<MachineRole>("an ssh session with no desktop", "looks-like-server");
      return found<MachineRole>(`the platform (${caps.platform})`, "workstation");
    }),
    attempt(async () => {
      if (connectionPath(env) === null) return unknown;
      const boxes = await readBoxes(fs, env, caps);
      const active = boxes.boxes.find((b) => b.name === boxes.active) ?? null;
      return found("saved connections", { active: active?.host ?? null, hosts: boxes.boxes.map((b) => b.host) });
    }),
    attempt(async () => {
      if (!(env.HOME || env.USERPROFILE)) return unknown;
      const rows = [...configCandidates(await readSshHosts(fs, env)), ...(await historyCandidates(fs, env))];
      const specs = [...new Map(rows.map((r) => [r.address, r.spec])).values()];
      return found("ssh config and history", specs);
    }),
    attempt(async () => {
      const out: Array<{ provider: string; accounts: string[] }> = [];
      for (const provider of RELEASE_PROVIDERS) {
        const accounts = await detectAccounts(provider, fs, env, caps.platform);
        if (accounts.length > 0) out.push({ provider: provider.id, accounts: accounts.map((a) => a.name) });
      }
      return found("cloud CLI sign-ins on this machine", out);
    }),
    attempt(async () => {
      const dir = cloudDir(env);
      if (dir === null) return unknown;
      const servers = await listServers(fs, dir);
      return found(
        "servers foxden rented",
        servers.filter((s) => s.status !== "destroyed").map((s) => ({ name: s.name, status: s.status })),
      );
    }),
    boxFs === null ? Promise.resolve(null) : readInstall(boxFs, menu.probeInstalled),
    attempt(async () => {
      if (credentialsPath(env) === null) return unknown;
      const email = await menu.probeSignedIn(fs, env, caps);
      return found("saved sign-in", email);
    }),
    attempt(async () => {
      const v = await menu.probeVerdicts(fs, env, caps, host);
      return found("the last doctor run on this machine", v.doctor);
    }),
  ]);

  return {
    machine: { platform: caps.platform, localIsServer, role },
    box: { host, saved, known },
    cloud: { accounts, rented },
    install: installFacts ?? { installed: unknown, products: unknown, admin: unknown, suiteKeys: unknown },
    signedIn,
    aiKey: aiKeyIn(env),
    verdicts: { doctor: verdicts },
  };
}

async function readInstall(boxFs: FsPort, probeInstalled: (fs: FsPort) => Promise<boolean | null>): Promise<Situation["install"]> {
  const from = "the box's install record";
  const installedAnswer = await probeInstalled(boxFs);
  const [products, suiteKeys] = await Promise.all([
    attempt(async () => {
      const { installedProducts } = await import("./commands/resolve-product.ts");
      return found(from, await installedProducts(boxFs, await readInstallRecord(boxFs)));
    }),
    attempt(async () => found("the box's suite record", Object.keys(await readSuiteRecord(boxFs)).sort())),
  ]);
  const admin: Fact<boolean> = products.source === "found" ? found(from, products.value.includes("management")) : unknown;
  return {
    installed: installedAnswer === null ? unknown : found("the box's install record and product .env files", installedAnswer),
    products,
    admin,
    suiteKeys,
  };
}

/** The first AI-key variable set in `env`, by name, with the provider its shape implies. The value goes no further. */
function aiKeyIn(env: Env): Situation["aiKey"] {
  for (const variable of AI_KEY_VARIABLES) {
    const key = env[variable];
    if (key === undefined || key.trim() === "") continue;
    // ANTHROPIC_API_KEY alone has only ever meant Anthropic; the rest are read from the key's shape.
    if (variable.endsWith("ANTHROPIC_API_KEY")) return found("environment", { variable, provider: "anthropic" });
    const detected = detectAiProvider({
      key,
      ...(env.AI_BASE_URL ? { baseUrl: env.AI_BASE_URL } : {}),
      ...(env.AI_PROVIDER ? { explicit: env.AI_PROVIDER } : {}),
    });
    return found("environment", { variable, provider: detected.ok ? detected.provider : null });
  }
  return found("environment", null);
}

/** The part of a situation the next step is judged from. */
export function nextState(s: Situation): NextState {
  const doctor = s.verdicts.doctor;
  return {
    host: s.box.host,
    localIsServer: s.machine.localIsServer,
    installed: s.install.installed.source === "found" ? s.install.installed.value : null,
    doctor: doctor.source === "found" ? doctor.value : null,
  };
}
