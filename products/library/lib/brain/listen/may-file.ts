/**
 * How the brain's agent can file a call's page in a space: a version where AI writes there and the agent
 * can edit, a proposed page where it may suggest, else why not. The listener files by it, and naming a
 * space for calls with no company is checked against it, so one the brain cannot file in is refused there.
 * It grants nothing.
 */
import type { DbOrTx } from "@/lib/db/client";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { allowedFrom, COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { agentsIn } from "@/lib/spaces/types";
import { aiReachIn } from "@/lib/write/access";

export type BrainFiling = "version" | "proposal" | BrainFilingRefusal;
export type BrainFilingRefusal = "narrowed" | "read-only" | "no-right";

export const brainViewer = (organisationId: string, userId: string): Viewer => ({ id: userId, organisationId, role: "member", kind: "agent" });

export async function brainFiling(db: DbOrTx, agent: Viewer, spaceId: string): Promise<BrainFiling> {
  const space = await getSpace(db, agent, { id: spaceId });
  if (!space) return "narrowed";
  const reach = space.kind === "mirrored" ? "read" : aiReachIn({ ...space, agents: agentsIn(space) }, agent.id);
  if (reach === "read") return "read-only";
  if (reach === "write" && canEditPages(space)) return "version";
  const set = (await spaceCollaboration(db, space.id)) ?? COLLABORATION_DEFAULTS;
  return allowedFrom(set.suggestionsFrom, space.right) ? "proposal" : "no-right";
}

/** Why the brain cannot file in `space` (its name), what would let it, and who can: Settings, AI's and a setup file's words. */
export function brainFilingWords(why: BrainFilingRefusal, space: string): { why: string; fix: string; who: "admins" | "space-managers" } {
  const member = `A manager of ${space} adds the brain's agent as a member who can edit (the space's settings, Members)`;
  if (why === "narrowed") return { why: `The brain's agent cannot open ${space}: only its members can, and the agent is not one.`, fix: `${member}.`, who: "space-managers" };
  if (why === "read-only") return { why: `The space type of ${space} lets AI only read there.`, fix: "A manager lets agents suggest or write in that space type (Settings, Space types).", who: "admins" };
  return { why: `The brain's agent can read ${space} but may neither write nor suggest there.`, fix: `${member}, or lets readers suggest there.`, who: "space-managers" };
}
