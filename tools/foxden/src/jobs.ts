/**
 * What people want done, mapped to the products that do it: the one table the opener's product question reads.
 *
 * A person arriving with "I want meeting notes" does not know the codename Arctic. The words here are the jobs; the
 * ids are manifest ids, so the table cannot name a product the binary does not carry, and what `foxden init` can
 * install is derived from the manifests (`INSTALLABLE_IDS`), never restated. A job whose product is not installable
 * here (Pulse is operate-only; `FOXDEN_DISABLED_PRODUCTS` can switch one off) is simply not offered.
 */
import { catalog, disabledProducts } from "./catalog.ts";
import { INSTALLABLE_IDS } from "./manifest/load.ts";

type Env = Readonly<Record<string, string | undefined>>;

export interface Job {
  /** Stable answer value. */
  id: string;
  /** The job, in a person's words. */
  label: string;
  /** Manifest ids that do it; `null` is "every installable product". */
  products: readonly string[] | null;
}

/** The jobs, in the order they are offered. The only place these words are written. */
export const JOBS: readonly Job[] = [
  { id: "meetings", label: "meeting notes", products: ["recall"] },
  { id: "signatures", label: "signatures", products: ["corsac"] },
  { id: "crm", label: "CRM", products: ["fennec"] },
  { id: "forms", label: "forms", products: ["pampas"] },
  { id: "library", label: "docs library", products: ["library"] },
  { id: "inbox", label: "support inbox", products: ["communications"] },
  { id: "calls", label: "calls", products: ["cape"] },
  { id: "suite", label: "whole suite", products: null },
];

/** A job as the question draws it: its words, with the codename (or names) as the hint. */
export interface JobOption {
  id: string;
  label: string;
  hint: string;
}

/** The ids installable here: the manifests' own, less what this machine switched off. */
export function installableHere(env: Env): string[] {
  const off = disabledProducts(env);
  const disabled = "ids" in off ? off.ids : [];
  return INSTALLABLE_IDS.filter((id) => !disabled.includes(id));
}

/** The product ids a job needs, keeping only those installable here. */
export function idsFor(job: Job, env: Env): string[] {
  const here = installableHere(env);
  return job.products === null ? here : job.products.filter((id) => here.includes(id));
}

/** The jobs worth offering here: one whose products are all unavailable is dropped, never shown dead. */
export function jobOptions(env: Env): JobOption[] {
  const names = new Map(catalog().map((e) => [e.id, e.name]));
  return JOBS.flatMap((job) => {
    const ids = idsFor(job, env);
    if (ids.length === 0) return [];
    // The whole suite is named by what it is; a single job by its codename.
    const hint = job.products === null ? "every product, one sign-in" : ids.map((id) => names.get(id) ?? id).join(", ");
    return [{ id: job.id, label: job.label, hint }];
  });
}

/** The manifest ids behind the chosen jobs, deduplicated, in the order the jobs are listed. */
export function productsForJobs(jobIds: readonly string[], env: Env): string[] {
  const out: string[] = [];
  for (const job of JOBS) {
    if (!jobIds.includes(job.id)) continue;
    for (const id of idsFor(job, env)) if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** The labels of the chosen jobs, for the plan card. */
export function jobWords(jobIds: readonly string[]): string {
  return JOBS.filter((j) => jobIds.includes(j.id))
    .map((j) => j.label)
    .join(", ");
}
