/**
 * The organisation's people over MCP: `list_people` reads them. Adding a person, changing their level and a person's
 * own name are Foxden Admin's tools: these are served to its gateway alone, and Admin is where people are managed then.
 */
import { getDb } from "@/lib/db/client";
import { adminPeopleUrl } from "@/lib/people/from-admin";
import { listPeople } from "@/lib/people/people";
import { getPage } from "@/lib/pages/queries";
import { mentionCandidates } from "@/lib/comments/people";
import { iso, json, NOT_FOUND_PAGE, str, viewerOf, type Tool } from "./answer";
import { READ } from "./kit";

const listPeopleTool: Tool = {
  def: {
    name: "list_people",
    title: "List the organisation's people and agents",
    description:
      "Everyone in the organisation, as Settings, People lists them: each person and agent with their id, name, address, level (manager or member), whether they are an agent, their standing (active, invited, deactivated) and when they joined, and where people are managed (here, or Foxden Admin). " +
      "With page_id instead, the people a comment on that page may mention: the active people who can read it. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { page_id: { type: "string", description: "A page: list who a comment on it may mention, instead of everyone." } },
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const viewer = viewerOf(ctx);
    if (args.page_id !== undefined) {
      const page = await getPage(getDb(), viewer, str(args.page_id));
      if (!page) return NOT_FOUND_PAGE();
      const people = await mentionCandidates(getDb(), viewer, { spaceId: page.spaceId });
      return json({ page_id: page.id, people: people.map((p) => ({ user_id: p.id, name: p.name, email: p.email })) });
    }
    const people = await listPeople(getDb(), viewer);
    return json({
      managed_in: adminPeopleUrl() ? { where: "Foxden Admin", url: adminPeopleUrl() } : { where: "here" },
      people: people.map((p) => ({ user_id: p.id, name: p.name, email: p.email, level: p.role === "admin" ? "manager" : "member", agent: p.agent, status: p.status, has_password: p.hasPassword, joined_at: iso(p.joined) })),
    });
  },
};

export const peopleTools: Tool[] = [listPeopleTool];
