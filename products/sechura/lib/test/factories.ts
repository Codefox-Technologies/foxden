import { sql } from "drizzle-orm";
import { actorFromPrincipal, loadActor, loadPrincipal, loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import type { CommandContext } from "@/lib/core/records/commands";
import {
  addField, addStage, createBoard, createObjectType, setAllowedParents, setBoardMember, type FieldInput,
} from "@/lib/core/schema/commands";
import type { EditPreset, Id, ObjectTypeDef, PrincipalRow, StageCategory, Visibility } from "@/lib/core/types";
import { one, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { createPrincipal, createTeam, provisionWorkspace } from "@/lib/principals/commands";
import { loadTypeDefs } from "@/lib/core/defs";
import type { PortalActor } from "@/lib/portal/contract";
import { applyClientAccountOp, findClientAccount } from "@/lib/clients/accounts";
import { addClientContact } from "@/lib/clients/contacts";

/** Everything goes through the real commands (no raw inserts). */
export interface Seed { workspaceId: Id; admin: Actor; system: Actor }

export async function seedWorkspace(): Promise<Seed> {
  return withCommandTx(async (tx) => {
    const { workspaceId, adminId } = await provisionWorkspace(tx, { name: "Test Co", admin: { email: "admin@test.example", name: "Ada Admin" } });
    const admin = await loadActor(tx, adminId, { recentAuth: true });
    const system = systemActor(await loadSystemPrincipal(tx, workspaceId));
    return { workspaceId, admin, system };
  });
}

let n = 0;
export async function makePrincipal(seed: Seed, opts: { kind?: "member" | "guest" | "agent"; role?: "admin" | "member"; name?: string; capabilities?: string[] } = {}): Promise<Actor> {
  const kind = opts.kind ?? "member";
  const i = ++n;
  return withCommandTx(async (tx) => {
    const p: PrincipalRow = await createPrincipal(tx, seed.system, {
      kind, name: opts.name ?? `${kind} ${i}`,
      ...(kind === "agent" ? { key: `agent_${i}`, capabilities: opts.capabilities ?? ["records.read", "records.write"] } : { email: `${kind}${i}@test.example` }),
      ...(kind === "member" ? { role: opts.role ?? "member" } : {}),
    });
    return actorFromPrincipal(p, [], { channel: kind === "agent" ? "agent" : "ui", recentAuth: true });
  });
}

let accounts = 0;
export async function makeClientAccount(seed: Seed, opts: { key?: string; name?: string } = {}): Promise<{ id: Id; key: string; name: string }> {
  const i = ++accounts;
  const key = opts.key ?? `client_${i}`;
  const name = opts.name ?? `Client ${i}`;
  return withCommandTx(async (tx) => {
    await applyClientAccountOp(tx, seed.workspaceId, { op: "create_client_account", key, name });
    const a = (await findClientAccount(tx, seed.workspaceId, key))!;
    return { id: a.id, key: a.key, name: a.name };
  });
}

/**
 * `actor`: the principal on the staff command path (what a client's command runs as, after
 * authorizeClientAction). `portal`: what a portal read or action takes.
 */
export async function makeClient(seed: Seed, account: { id: Id }, opts: { name?: string; email?: string } = {}): Promise<{ actor: Actor; portal: PortalActor }> {
  const i = ++n;
  const name = opts.name ?? `Client ${i}`;
  const email = (opts.email ?? `client${i}@client.example`).toLowerCase();
  const p = await withCommandTx(async (tx) => {
    const key = (await one<{ key: string }>(tx, sql`SELECT key FROM client_account WHERE id = ${account.id}`))!.key;
    const c = await addClientContact(tx, seed.admin, { account: key, name, email });
    return loadPrincipal(tx, c.id);
  });
  return {
    actor: actorFromPrincipal(p, []),
    portal: { kind: "portal", workspaceId: seed.workspaceId, principalId: p.id, clientAccountId: account.id, name, email, sessionId: null },
  };
}

export async function makeTeam(seed: Seed, key: string, members: Actor[]): Promise<Id> {
  return withCommandTx((tx) => createTeam(tx, seed.system, { key, name: key, memberIds: members.map((m) => m.principal.id) }));
}

export async function makeType(seed: Seed, key: string, prefix: string, fields: Array<Omit<FieldInput, "objectTypeId">> = []): Promise<ObjectTypeDef> {
  return withCommandTx(async (tx) => {
    const t = await createObjectType(tx, seed.system, { key, name: key[0]!.toUpperCase() + key.slice(1), numberPrefix: prefix });
    for (const f of fields) await addField(tx, seed.system, { ...f, objectTypeId: t.id });
    return loadTypeDefs(tx, t.id);
  });
}

export async function makeStatus(seed: Seed, typeId: Id, key: string, stages: Array<{ key: string; category?: StageCategory }>): Promise<Id> {
  return withCommandTx(async (tx) => {
    const f = await addField(tx, seed.system, { objectTypeId: typeId, key, name: key, type: "status" });
    for (const s of stages) await addStage(tx, seed.system, { fieldId: f.id, key: s.key, label: s.key, category: s.category ?? "open" });
    return f.id;
  });
}

export async function allowParents(seed: Seed, typeId: Id, parents: Id[]): Promise<void> {
  await withCommandTx((tx) => setAllowedParents(tx, seed.system, { objectTypeId: typeId, allowedParentTypeIds: parents }));
}

export async function makeBoard(seed: Seed, typeId: Id, key: string, opts: { owner?: Actor; visibility?: Visibility; editPreset?: EditPreset } = {}) {
  return withCommandTx((tx) => createBoard(tx, seed.system, {
    key, name: key, objectTypeId: typeId, visibility: opts.visibility ?? "org", editPreset: opts.editPreset ?? "edit_all",
    ownerId: (opts.owner ?? seed.admin).principal.id,
  }));
}

export async function addMember(seed: Seed, boardId: Id, who: Actor, preset: EditPreset = "edit_all"): Promise<void> {
  await withCommandTx((tx) => setBoardMember(tx, seed.system, { boardId, principalId: who.principal.id, preset }));
}

export async function defsOf(typeId: Id): Promise<ObjectTypeDef> {
  return withReadSnapshot((tx) => loadTypeDefs(tx, typeId));
}

export function run<T>(actor: Actor, fn: (ctx: CommandContext) => Promise<T>): Promise<T> {
  return withCommandTx((tx: Tx) => fn({ tx, actor }));
}

export function read<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withReadSnapshot(fn);
}
