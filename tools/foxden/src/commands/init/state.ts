/**
 * An install that stopped part way (a step that failed, ^C, a closed terminal): what it was doing, and what is needed to
 * go on with it. The record is written after every step and removed once the last one is done, so a server with one has
 * an unfinished install, which `foxden` and `foxden status` say too.
 */
import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { ADMIN_APP_ID, plainName } from "../../catalog.ts";
import { seedEnv } from "../../env/seed.ts";
import { loadManifest } from "../../manifest/load.ts";
import type { FsPort } from "../../ports/fs.ts";
import { domainOps, installedOn } from "../domain.ts";
import { companyDomain } from "./steps.ts";

export const STATE_FILE = ".foxden-init-state.json";
export const STATE_VERSION = 1;
/** Where an install of more than one app keeps it; Arctic alone keeps its own beside its files. */
export const STATE_DIR = "/opt/foxden";

export interface InitState {
  version: number;
  startedAt: string;
  completedStepIds: string[];
  /** Never a secret: `redactAnswers`. */
  answers: Record<string, string>;
  /** The products a whole-box run installs, so the next run continues the same selection without asking it again. */
  products?: string[];
  /** The foxden that wrote it. Another one may do a finished step differently, so it does them all again: each keeps
   * what is there. */
  by?: string;
  /** Every product already installed (its `.env` on the box) when the run first began: a resumed run reads this, not
   * the box, so what the stopped run installed is not taken for an earlier install (launch test: ^C during
   * the pull, then `--resume`, handed a fresh suite over as products that "joined an Admin installed before them").
   * Before `by` was written it named only the ones the run itself was installing. */
  existedBefore?: string[];
}

export async function loadState(fs: FsPort, path: string): Promise<InitState | null> {
  if (!(await fs.exists(path))) return null;
  try {
    const parsed = JSON.parse(await fs.readFile(path)) as InitState;
    if (parsed.version !== STATE_VERSION || !Array.isArray(parsed.completedStepIds)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** What it was installing, the answers it had, and where that is written. */
export interface StoppedRun {
  state: InitState;
  products: string[];
  path: string;
}

/** The install that stopped on this server, if one did: the whole-box run's record, or Arctic's own when it went on
 * alone. */
export async function stoppedRun(fs: FsPort, arcticDir: string = loadManifest("recall").installDir): Promise<StoppedRun | null> {
  const wholePath = `${STATE_DIR}/${STATE_FILE}`;
  const whole = await loadState(fs, wholePath);
  if (whole !== null) return whole.products?.length ? { state: whole, products: whole.products, path: wholePath } : null;
  const path = `${arcticDir}/${STATE_FILE}`;
  const alone = await loadState(fs, path);
  return alone === null ? null : { state: alone, products: ["recall"], path };
}

/** The apps it was about, by their plain names, Admin last. An Admin that was there before only takes part. */
export function appsOf({ state, products }: StoppedRun): string[] {
  const fresh = products.filter((id) => !(state.existedBefore ?? []).includes(id));
  const about = fresh.length > 0 ? fresh : products;
  return [...about.filter((id) => id !== ADMIN_APP_ID), ...about.filter((id) => id === ADMIN_APP_ID)].map(plainName);
}

/** The same apps as the stopped install, or none named. */
export const sameApps = (stopped: StoppedRun, ids: readonly string[] | null): boolean =>
  ids === null || (ids.every((id) => stopped.products.includes(id)) && stopped.products.every((id) => ids.includes(id) || id === ADMIN_APP_ID));

/** Nothing was installed on the server before the install that stopped, so its domain is still nobody's address. A
 * record from before `by` cannot say so. */
export const firstInstall = ({ state }: StoppedRun): boolean => state.by !== undefined && state.existedBefore?.length === 0;

/** A first install that stopped, told another domain. Nobody uses its apps yet, so what it wrote so far is turned to
 * that one, and every step is done again over it. */
export async function turnTo(fs: FsPort, { state, path }: StoppedRun, domain: string): Promise<void> {
  const answers: InitState["answers"] = { ...state.answers, domain };
  // The company is filed under that domain too, where the owner's address names none (`companyDomain`).
  const [was, now] = [companyDomain(state.answers) ?? "", companyDomain(answers) ?? ""];
  if (answers.orgName === was) answers.orgName = now;
  const made = await installedOn(fs);
  const ops = domainOps(made, domain);
  for (const { manifest, env } of made) {
    const company = manifest.env.flatMap((row) => {
      if (row.kind !== "derived" || (row.shape !== "email-domain" && row.shape !== "org-id")) return [];
      const named = row.shape === "org-id" ? orgIdForDomain : (d: string) => d;
      return env.get(row.key) === named(was) && was !== now ? [{ key: row.key, value: named(now) }] : [];
    });
    const changed = [...(ops.get(manifest.id) ?? []), ...company];
    if (changed.length > 0) await seedEnv(fs, `${manifest.installDir}/.env`, changed);
  }
  await fs.writeFileAtomic(path, `${JSON.stringify({ ...state, completedStepIds: [], answers }, null, 2)}\n`, 0o600);
}
