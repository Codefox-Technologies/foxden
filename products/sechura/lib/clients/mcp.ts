import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { ApiError } from "@/lib/api/errors";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { listClientAccounts } from "./accounts";

/**
 * Keys and names only, never for a guest. Contacts and their addresses are never served over a machine
 * channel.
 */
export const ListClientAccountsInput = z.object({
  include_archived: z.boolean().optional().describe("Include archived accounts (default: live ones only)."),
}).strict();

export async function listClientAccountsOp(actor: Actor, raw: unknown) {
  const r = ListClientAccountsInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return apiRead(async (tx) => ({
    accounts: (await listClientAccounts(tx, actor, { includeArchived: r.data.include_archived })).map((a) => ({
      key: a.key, name: a.name, archived: a.archivedAt !== null, active_contacts: a.activeContacts,
    })),
  }));
}

export const CLIENT_TOOLS: WorkToolset = [
  tool({
    name: "list_client_accounts", title: "List client accounts", scope: "read",
    description: "The workspace's client accounts (the customers whose records may appear in the client portal), by key and name. " +
      "A record's client account is the `client_account` attribute in conditions (compare by key). Accounts are created and changed " +
      "only by people in the app, never over this connection.",
  }, ListClientAccountsInput, listClientAccountsOp),
];
