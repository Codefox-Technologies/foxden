/**
 * The fleet registry: the boxes `foxden-admin` iterates over. The provisioner
 * (`foxden-admin provision`, issue #733) writes rows here; an operator may
 * still add our own estate's boxes to `~/.config/foxden/fleet.json` by hand.
 *
 *   { "v": 1, "boxes": [
 *     { "id": "codefox",  "host": "deploy@prod-box",  "ring": 0, "products": ["recall", "crm"] },
 *     { "id": "zed-meet", "host": "deploy@198.51.100.77", "ring": 1, "cohort": "zed", "products": ["recall"] }
 *   ] }
 *
 * Ring 0 is environment #0: our own estate, the permanent canary. Ring 1 is
 * customer environments, grouped in cohorts; a rollout walks cohorts in the
 * order they first appear in the file, one box at a time.
 */
import { z } from "zod/v3";
import { configHome } from "../auth/credentials.ts";
import { readPrivateFile, type FsPort } from "../ports/fs.ts";
import type { Capabilities, Env } from "../term/capabilities.ts";

const HOST_PATTERN = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+(?::\d{1,5})?$/;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const ENVIRONMENT_STATUSES = ["provisioning", "installing", "healthy", "unhealthy", "failed", "ejected"] as const;

/** One stretch of a module being enabled in an environment (issue #736). The
 * registry: not the box, is the record billing reads, so a module enabled
 * mid-month and dropped later is two dates here, not a guess from `compose ps`.
 * `to` is null while the module is on. */
export const ModuleSpanSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().nullable(),
});
export type ModuleSpan = z.infer<typeof ModuleSpanSchema>;

/** What the provisioner knows about a box it made (canon §5.5): customer, the
 * VM, the hosts, where the secrets are, and the phase the run reached: written
 * at every phase change, so a run that died still names the server it made. */
export const EnvironmentSchema = z.object({
  customer: z.string().regex(ID_PATTERN),
  domain: z.string().min(1),
  /** Every public host the products answer on. */
  hosts: z.array(z.string().min(1)),
  tier: z.string().min(1),
  location: z.string().min(1),
  serverType: z.string().nullable(),
  serverId: z.number().int().nullable(),
  ipv4: z.string().nullable(),
  /** The generated `--env-file` on the control plane: the vault half of §5.4. */
  envFile: z.string().min(1),
  status: z.enum(ENVIRONMENT_STATUSES),
  /** product id → served version, from `status --json` once healthy. */
  versions: z.record(z.string().nullable()),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  /** The box's generated SSH host key (public half only), so a resumed run can trust the server it made last time. */
  hostKeyPublic: z.string().optional(),
  /** The last error, on a `failed` row. */
  error: z.string().optional(),
  /** Enabled-module history, the billing feed's source of truth (#736). Absent on a row written before it existed. */
  modules: z.array(ModuleSpanSchema).optional(),
  /** The server type's list price when it was picked: so the feed can show the margin under a per-module price. */
  serverPriceMonthly: z.number().nullable().optional(),
  /** The customer brought their own LLM key (canon §5.4): metered AI is recorded, never billed. */
  byoLlm: z.boolean().optional(),
  /** Set with `status: "ejected"`; nothing accrues from this day (canon §5.4). */
  ejectedAt: z.string().optional(),
});
export type Environment = z.infer<typeof EnvironmentSchema>;

export const BoxSchema = z.object({
  id: z.string().regex(ID_PATTERN, "an id is lowercase letters, digits and hyphens"),
  host: z.string().regex(HOST_PATTERN, "a host is [user@]host[:port]"),
  identity: z.string().min(1).optional(),
  ring: z.union([z.literal(0), z.literal(1)]),
  cohort: z.string().regex(ID_PATTERN, "a cohort is lowercase letters, digits and hyphens").optional(),
  products: z.array(z.string().min(1)).min(1),
  /** Absent on a box an operator wrote by hand. */
  environment: EnvironmentSchema.optional(),
});

export const FleetSchema = z.object({
  v: z.literal(1),
  boxes: z.array(BoxSchema).min(1),
});

export type Box = z.infer<typeof BoxSchema>;
export type Fleet = z.infer<typeof FleetSchema>;

export function fleetPath(env: Env): string | null {
  const base = configHome(env);
  return base === null ? null : `${base}/foxden/fleet.json`;
}

/** An environment's own directory beside the registry: `install.env`, `usage.jsonl`, `eject.json`. */
export function environmentDir(registryFile: string, id: string): string {
  return `${registryFile.slice(0, registryFile.lastIndexOf("/"))}/fleet/${id}`;
}

export type FleetRead = { ok: true; fleet: Fleet; path: string } | { ok: false; error: string };

/** Parses registry text; every refusal names the row. Exported for tests and for the provisioner. */
export function parseFleet(raw: string): { ok: true; fleet: Fleet } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "the registry is not JSON" };
  }
  const parsed = FleetSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const where = issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
    return { ok: false, error: `the registry does not parse${where}: ${issue.message}` };
  }
  const fleet = parsed.data;
  const ids = new Set<string>();
  for (const box of fleet.boxes) {
    if (ids.has(box.id)) return { ok: false, error: `two boxes are named "${box.id}"; ids are unique` };
    ids.add(box.id);
    if (box.ring === 1 && box.cohort === undefined) {
      return { ok: false, error: `box "${box.id}" is in ring 1 with no cohort; every customer box names one` };
    }
  }
  return { ok: true, fleet };
}

export async function readFleet(fs: FsPort, env: Env, caps: Capabilities): Promise<FleetRead> {
  const path = fleetPath(env);
  if (path === null) return { ok: false, error: "no config home; set HOME or XDG_CONFIG_HOME" };
  if (!(await fs.exists(path))) {
    return { ok: false, error: `no fleet registry at ${path}\n  → write one: {"v":1,"boxes":[{"id":…,"host":…,"ring":0,"products":[…]}]}` };
  }
  const raw = await readPrivateFile(fs, path, caps);
  if (raw === null) return { ok: false, error: `the fleet registry at ${path} could not be read` };
  const parsed = parseFleet(raw);
  if (!parsed.ok) return { ok: false, error: `${parsed.error} (${path})` };
  return { ok: true, fleet: parsed.fleet, path };
}

/** A box's products that this rollout concerns; a box without the product is skipped, not failed. */
export function boxesServing(fleet: Fleet, product: string): Box[] {
  return fleet.boxes.filter((b) => b.products.includes(product));
}

/** Ring 1 grouped by cohort, in first-appearance order. */
export function cohortsOf(boxes: readonly Box[]): Array<{ cohort: string; boxes: Box[] }> {
  const out: Array<{ cohort: string; boxes: Box[] }> = [];
  for (const box of boxes) {
    if (box.ring !== 1) continue;
    const cohort = box.cohort!;
    const found = out.find((c) => c.cohort === cohort);
    if (found) found.boxes.push(box);
    else out.push({ cohort, boxes: [box] });
  }
  return out;
}

/** The registry for a writer: a missing file is an empty fleet, an unreadable one a refusal. */
export async function readFleetOrEmpty(fs: FsPort, path: string): Promise<{ ok: true; fleet: Fleet } | { ok: false; error: string }> {
  if (!(await fs.exists(path))) return { ok: true, fleet: { v: 1, boxes: [] } };
  const parsed = parseFleet(await fs.readFile(path));
  return parsed.ok ? parsed : { ok: false, error: `${parsed.error} (${path})` };
}

/** Insert or replace the box with `box.id`, atomically and private: the file carries hosts and key paths. */
export async function upsertBox(fs: FsPort, path: string, box: Box): Promise<void> {
  const read = await readFleetOrEmpty(fs, path);
  if (!read.ok) throw new Error(read.error);
  const boxes = [...read.fleet.boxes];
  const idx = boxes.findIndex((b) => b.id === box.id);
  if (idx === -1) boxes.push(box);
  else boxes[idx] = box;
  const dir = path.slice(0, path.lastIndexOf("/"));
  if (dir !== "") await fs.mkdir(dir, 0o700);
  await fs.writeFileAtomic(path, `${JSON.stringify({ v: 1, boxes }, null, 2)}\n`, 0o600);
}
