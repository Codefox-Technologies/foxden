import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { describeConfiguration } from "@/lib/changesets/proposals";
import { fieldType, isComputedType } from "@/lib/core/fields/registry";
import { StoredDefinition } from "@/lib/core/sla/policy";
import { typeLabels } from "@/lib/changesets/model";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { aiMode } from "@/lib/ai/mode";
import { admissionRefusal, loadAiSettings } from "@/lib/ai/settings";
import { aiProviderWords } from "./review";
import { SUITE_MOMENTS } from "@/lib/suite-events/moments";
import { adminPeer } from "@/lib/suite-events/subscribe";
import type { SuiteEventOption } from "@/lib/ui/automations";

/**
 * Only boards the reader can read are listed; everything else here is configuration every member may
 * already describe.
 */
export interface BuilderField {
  key: string; name: string; type: string; computed: boolean; settable: boolean;
  /** A unique key: what a find_record can look a record up by. */
  unique: boolean;
  choices?: Array<{ id: string; label: string }>;
  stages?: Array<{ id: string; key: string; label: string }>;
  /** Link fields: the target type's key. */
  target?: string;
  /** The type's main status (its role, else its first status field). */
  main?: true;
  /** Its minor units are what a value is held in. */
  currency?: string;
}
export interface BuilderModel {
  types: Array<{ id: Id; key: string; name: string; fields: BuilderField[] }>;
  boards: Array<{ id: Id; key: string; name: string; objectType: string; private: boolean }>;
  /** An agent is assignable like a person; it gets no notices and never email. */
  people: Array<{ id: Id; name: string; kind: "member" | "agent" }>;
  teams: Array<{ id: Id; key: string; name: string }>;
  emailTemplates: Array<{ id: Id; name: string }>;
  approvalPolicies: Array<{ key: string; name: string; objectType: string }>;
  documentTemplates: Array<{ id: Id; name: string; objectType: string }>;
  slaPolicies: Array<{ id: Id; name: string; objectType: string }>;
  endpoints: string[];
  mailboxes: string[];
  /** None while Sechura is not connected to Admin, which carries them. */
  suiteEvents: SuiteEventOption[];
  /** Why not, when an AI step can't publish now, and where its data goes when it can. */
  ai: { available: boolean; destination: string; reason: string | null };
}

export async function builderModel(tx: Tx, actor: Actor): Promise<BuilderModel> {
  const { model } = await describeConfiguration(actor);
  const ws = actor.principal.workspaceId;
  const typeKey = new Map(model.types.map((t) => [t.id, t.key]));
  const typeName = typeLabels(model);
  const readable = new Set(model.boards.map((b) => b.id));
  const q = <T>(s: ReturnType<typeof sql>) => rows<T>(tx, s);
  const mode = aiMode();
  const aiNo = admissionRefusal(await loadAiSettings(tx, ws), "step", mode);
  const [people, teams, emails, policies, docs, slas, endpoints] = await Promise.all([
    q<{ id: Id; name: string; kind: "member" | "agent" }>(sql`SELECT id, name, kind FROM principal WHERE workspace_id = ${ws} AND kind IN ('member', 'agent') AND deactivated_at IS NULL ORDER BY lower(name)`),
    q<{ id: Id; key: string; name: string }>(sql`SELECT id, key, name FROM team WHERE workspace_id = ${ws} AND archived_at IS NULL ORDER BY lower(name)`),
    q<{ id: Id; name: string }>(sql`SELECT id, name FROM email_template WHERE workspace_id = ${ws} AND archived_at IS NULL ORDER BY lower(name)`),
    q<{ key: string; name: string; object_type_id: Id }>(sql`SELECT key, name, object_type_id FROM approval_policy WHERE workspace_id = ${ws} AND archived_at IS NULL ORDER BY lower(name)`),
    q<{ id: Id; name: string; object_type_id: Id }>(sql`SELECT id, name, object_type_id FROM document_template WHERE workspace_id = ${ws} AND archived_at IS NULL AND current_version > 0 ORDER BY lower(name)`),
    q<{ id: Id; name: string; object_type_id: Id; definition: unknown }>(sql`
      SELECT p.id, p.name, p.object_type_id, v.definition FROM sla_policy p JOIN sla_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
      WHERE p.workspace_id = ${ws} AND p.archived_at IS NULL ORDER BY lower(p.name)`),
    q<{ kind: string; key: string }>(sql`SELECT kind, key FROM inbound_endpoint WHERE workspace_id = ${ws} AND disabled_at IS NULL ORDER BY key`),
  ]);
  return {
    types: model.types.filter((t) => !t.archived).map((t) => {
      const statuses = t.fields.filter((f) => !f.archived && f.type === "status");
      const main = statuses.find((f) => f.key === t.settings?.roles?.status) ?? statuses[0];
      return {
      id: t.id, key: t.key, name: typeName(t.key),
      fields: t.fields.filter((f) => !f.archived && fieldType(f.type).storage !== "none").map((f) => ({
        key: f.key, name: f.name, type: f.type, computed: isComputedType(f.type), unique: f.unique,
        settable: !isComputedType(f.type) && fieldType(f.type).storage !== "link",
        ...(f.options.choices ? { choices: f.options.choices.filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label })) } : {}),
        ...(f.stages ? { stages: f.stages.filter((s) => !s.archived).map((s) => ({ id: s.id, key: s.key, label: s.label })) } : {}),
        ...(f.options.targetObjectTypeId ? { target: typeKey.get(f.options.targetObjectTypeId) } : {}),
        ...(f.type === "currency" ? { currency: f.options.currency ?? "GBP" } : {}),
        ...(f === main ? { main: true as const } : {}),
      })),
      };
    }),
    boards: model.boards.filter((b) => !b.archived).map((b) => ({ id: b.id, key: b.key, name: b.name, objectType: b.objectType, private: b.visibility === "private" })),
    people, teams, emailTemplates: emails,
    approvalPolicies: policies.map((p) => ({ key: p.key, name: p.name, objectType: typeKey.get(p.object_type_id) ?? "" })),
    documentTemplates: docs.map((d) => ({ id: d.id, name: d.name, objectType: typeKey.get(d.object_type_id) ?? "" })),
    // An SLA policy on a board the reader can't read is absent, as in lib/cfg/read.ts.
    slaPolicies: slas.filter((d) => typeKey.has(d.object_type_id) && (StoredDefinition.parse(d.definition).match.boardIds ?? []).every((b) => readable.has(b)))
      .map((d) => ({ id: d.id, name: d.name, objectType: typeKey.get(d.object_type_id)! })),
    endpoints: endpoints.filter((e) => e.kind === "webhook").map((e) => e.key),
    mailboxes: endpoints.filter((e) => e.kind === "mailbox").map((e) => e.key),
    suiteEvents: adminPeer() ? SUITE_MOMENTS.map((m) => ({ source: m.source, event: m.event, label: m.label, filters: [...(m.filters ?? [])] })) : [],
    ai: {
      available: !aiNo,
      destination: aiProviderWords(),
      reason: aiNo?.message ?? null,
    },
  };
}
