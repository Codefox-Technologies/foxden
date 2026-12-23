import { z } from "zod/v3";
import { sql } from "drizzle-orm";
import type { ConfigOp } from "@/lib/changesets/ops";
import type { SectionIO } from "@/lib/config/section-io";
import type { WorkspaceSection } from "@/lib/config/workspace-file";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { KEY_RE } from "@/lib/changesets/ops";

/**
 * Contacts are people, not configuration, so they are never in the file. No machine channel may apply its
 * operations: a file from an agent is a proposal a person approves.
 */
export const ClientAccountsSectionSchema = z.array(z.object({
  key: z.string().regex(KEY_RE, "invalid_key"),
  name: z.string().trim().min(1).max(200),
  archived: z.boolean().optional(),
}).strict()).max(10_000);
export type ClientAccountsSection = z.infer<typeof ClientAccountsSectionSchema>;

/** Accounts first, so an automation can name one by key; archived last. */
const PHASE = { account: 15, archive: 103 } as const;

/** Nothing to hide: everyone who can export the file can list accounts. */
const io: SectionIO<ClientAccountsSection> = {
  kinds: ["clientAccount"],
  async read(tx, ws, ctx) {
    const all = await serializeClientAccounts(tx, ws);
    return ctx.includeArchived ? all : all.filter((a) => !a.archived);
  },
  entities: (list) => list.map((a) => ({
    kind: "clientAccount", path: `clientAccount:${a.key}`, ref: { key: a.key }, props: { name: a.name, archived: a.archived ?? false },
  })),
  plan(u) {
    const key = u.ref.key;
    const name = u.next.props.name as string;
    switch (u.change) {
      case "create":
        return [
          { op: { op: "create_client_account", key, name } as ConfigOp, phase: PHASE.account },
          ...(u.next.props.archived ? [{ op: { op: "archive_client_account", key } as ConfigOp, phase: PHASE.archive }] : []),
        ];
      case "set":
        if (u.prop !== "name") return `No operation changes a client account's ${u.prop}.`;
        return [{ op: { op: "update_client_account", key, set: { name: u.value } } as ConfigOp, phase: PHASE.account }];
      case "archive":
        return [{ op: { op: "archive_client_account", key } as ConfigOp, phase: PHASE.archive }];
      case "restore":
        return [
          { op: { op: "restore_client_account", key } as ConfigOp, phase: PHASE.account },
          ...(u.with?.name !== undefined ? [{ op: { op: "update_client_account", key, set: { name: u.with.name } } as ConfigOp, phase: PHASE.account }] : []),
        ];
    }
  },
};

export const CLIENT_ACCOUNTS_SECTION: WorkspaceSection<ClientAccountsSection> = {
  key: "clientAccounts", owner: "lane CL (lib/clients)", schema: ClientAccountsSectionSchema, io,
};

export async function serializeClientAccounts(tx: Tx, workspaceId: Id): Promise<ClientAccountsSection> {
  const r = await rows<{ key: string; name: string; archived: boolean }>(tx, sql`
    SELECT key, name, archived_at IS NOT NULL AS archived FROM client_account WHERE workspace_id = ${workspaceId} ORDER BY key`);
  return r.map((a) => ({ key: a.key, name: a.name, ...(a.archived ? { archived: true } : {}) }));
}
