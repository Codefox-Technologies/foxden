import { and, eq, isNull } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import type { Db } from "@/lib/db/client";
import { audit, organisations, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { Viewer } from "@/lib/spaces/access";

/** The longest name an agent takes, as a person's. */
export const MAX_AGENT_NAME = 80;

export interface AgentMade {
  agentId: string;
  name: string;
}

/**
 * An agent identity made in Library itself (build-phase §10 item 5): what Codefox
 * Admin's member invitation makes (lib/auth/members.ts), for an install with no Admin to send one. An admin
 * names it; it is filed in their organisation with them as its owner (`owner_user_id`), its personal space is
 * made with it, the agent and its owner managing it. From then on it is any agent: its own rights in each space,
 * every write marked as an AI's. It holds no key of its own: MCP reaches Library only through
 * the `foxden` gateway, which names a user by `app_user_id` (lib/mcp/auth.ts), and switching it off on People
 * refuses every call made as it.
 *
 * An agent never signs in, so its address is only a unique name for the row, under the organisation's domain
 * (`<name>-<random>@agents.<domain>`), never one anyone receives mail at.
 */
export async function addAgent(db: Db, viewer: Viewer, input: { name: string }): Promise<AgentMade> {
  if (viewer.role !== "admin") throw new Error("Only a manager can add an agent.");
  const name = input.name.replace(/\s+/g, " ").trim();
  if (!name) throw new Error("Name the agent, so people know whose work it is.");
  if (name.length > MAX_AGENT_NAME) throw new Error(`An agent's name is at most ${MAX_AGENT_NAME} characters.`);
  return db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: users.id, domain: organisations.domain })
      .from(users)
      .innerJoin(organisations, eq(organisations.id, users.organisationId))
      .where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
    if (!owner) throw new Error("Only a manager can add an agent.");
    const local = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "agent";
    const email = `${local}-${randomId(6).toLowerCase().replace(/[^a-z0-9]/g, "x")}@agents.${owner.domain}`;
    const agentId = newId("usr");
    await tx.insert(users).values({ id: agentId, organisationId: viewer.organisationId, kind: "agent", ownerUserId: owner.id, email, name, role: "member" });
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: viewer.organisationId,
      actorId: viewer.id,
      action: "user.added",
      subjectKind: "user",
      subjectId: agentId,
      detail: { via: "people", kind: "agent", owner: owner.id },
    });
    await ensurePersonalSpace(tx, { id: agentId, organisationId: viewer.organisationId, email }, { name, beside: owner.id });
    return { agentId, name };
  });
}
