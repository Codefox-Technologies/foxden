/**
 * Settings, People and Account over MCP (product owner: everything a screen does, a tool does):
 * `list_people` reads the organisation's people and agents, `add_person`, `add_agent` and
 * `set_person` are a manager's People controls, and `set_my_name` is a person's own Account. Each runs the
 * function the screen runs (lib/people/people.ts, lib/people/agents.ts), which checks the caller is a manager and keeps
 * the last-manager rule; while Foxden Admin manages people every change is refused with Admin's sentence, as on
 * screen (lib/people/from-admin.ts).
 *
 * A set-your-password link is a credential, so no tool makes or answers one: a manager makes it on screen, and a
 * person changes their own password on screen.
 */
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { addAgent } from "@/lib/people/agents";
import { assertPeopleAddedHere, assertPeopleLocal, adminPeopleUrl } from "@/lib/people/from-admin";
import { addPerson, listPeople, renameSelf, setActive, setRole } from "@/lib/people/people";
import { getPage } from "@/lib/pages/queries";
import { mentionCandidates } from "@/lib/comments/people";
import type { McpCtx } from "./auth";
import { ADMIN_ONLY, iso, json, NOT_FOUND_PAGE, str, viewerOf, type Tool } from "./answer";
import { CHANGE, firstWrong, keyedTool, PERSON_ONLY, READ, want } from "./kit";

/** A manager's door, refused for anyone else and for an agent identity (it never manages people). */
const managerOnly = (ctx: McpCtx, what: string) => (ctx.user.kind === "agent" ? PERSON_ONLY(what) : ctx.user.role !== "admin" ? ADMIN_ONLY(`Only a manager ${what.toLowerCase()}.`) : null);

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

const addPersonTool = keyedTool({
  name: "add_person",
  title: "Add a person to the organisation",
  description:
    'For a manager, as Settings, People\'s Add person, while Library manages its own people: a new person with their address, name and level ("member" or "manager"). Answers a set-your-password link to hand them, which works once, for 72 hours. ' +
    "Refused while Foxden Admin, or a central directory, brings people in: the refusal says where.",
  properties: {
    email: { type: "string", description: "Their email address." },
    name: { type: "string", description: "Their name." },
    level: { type: "string", enum: ["member", "manager"], description: "member, or manager (manages Library)." },
  },
  required: ["email", "name", "level"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "email", true), want.str(a, "name", true), want.oneOf(a, "level", ["member", "manager"], true)),
  run: async (ctx, a) => {
    const no = managerOnly(ctx, "Adds people");
    if (no) return no;
    assertPeopleAddedHere();
    // Their set-your-password link is a credential: it never enters a tool's answer. A manager copies it on screen.
    const { userId } = await addPerson(getDb(), viewerOf(ctx), { email: a.email as string, name: a.name as string, role: a.level === "manager" ? "admin" : "member" });
    return { user_id: userId, message: "Added. A manager hands them their set-your-password link from Settings, People in Vulpes (Make a link), which works once, for 72 hours." };
  },
  fallback: "Could not add them.",
});

const addAgentTool = keyedTool({
  name: "add_agent",
  title: "Add an agent identity",
  description:
    "For a manager, as Settings, People's Add agent, while Library manages its own people: an agent identity with a personal space it is managed beside. Choose it on Brain (set_brain's identity_id, grant_brain_report) as who the brain acts as or who reads the daily report. To work in pages itself, it connects through Foxden Admin.",
  properties: { name: { type: "string", description: "The agent's name." } },
  required: ["name"],
  annotations: CHANGE,
  check: (a) => want.str(a, "name", true),
  run: async (ctx, a) => {
    const no = managerOnly(ctx, "Adds agents");
    if (no) return no;
    assertPeopleAddedHere();
    const made = await addAgent(getDb(), viewerOf(ctx), { name: a.name as string });
    return { user_id: made.agentId, name: made.name, message: `${made.name} is added, with a personal space managed beside it.` };
  },
  fallback: "Could not add the agent.",
});

const setPersonTool = keyedTool({
  name: "set_person",
  title: "Change a person's level, or switch their account off or on",
  description:
    'For a manager, as a person\'s row on Settings, People: their level ("member" or "manager"), and active false to switch them off (signed out everywhere, nothing deleted) or true to switch them back on. The last active manager stays. Refused while Foxden Admin manages people.',
  properties: {
    user_id: { type: "string", description: "The person (list_people)." },
    level: { type: "string", enum: ["member", "manager"], description: "Their new level." },
    active: { type: "boolean", description: "false switches them off; true back on." },
  },
  required: ["user_id"],
  annotations: CHANGE,
  check: (a) => firstWrong(want.str(a, "user_id", true), want.oneOf(a, "level", ["member", "manager"]), want.bool(a, "active")) ?? (a.level === undefined && a.active === undefined ? "Send level, active, or both." : null),
  run: async (ctx, a) => {
    const no = managerOnly(ctx, "Changes people's accounts");
    if (no) return no;
    assertPeopleLocal();
    const viewer = viewerOf(ctx);
    if (a.level !== undefined) await setRole(getDb(), viewer, str(a.user_id), a.level === "manager" ? "admin" : "member");
    if (typeof a.active === "boolean") await setActive(getDb(), viewer, str(a.user_id), a.active);
    return { user_id: str(a.user_id), ...(a.level !== undefined ? { level: a.level } : {}), ...(typeof a.active === "boolean" ? { active: a.active } : {}), message: a.active === false ? "Deactivated, and signed out everywhere." : "Saved." };
  },
  fallback: "Could not change their account.",
});

const setMyNameTool = keyedTool({
  name: "set_my_name",
  title: "Change your own name",
  description: "As Settings, Account: the name the person you act for is shown by in Library (comments, history, rooms). Their password is never changed by a tool: they change it on screen.",
  properties: { name: { type: "string", description: "Your name, as people should see it." } },
  required: ["name"],
  annotations: CHANGE,
  check: (a) => want.str(a, "name", true),
  run: async (ctx, a) => {
    const [me] = await getDb().select().from(users).where(eq(users.id, ctx.user.id));
    await renameSelf(getDb(), me!, a.name as string);
    return { name: (a.name as string).replace(/\s+/g, " ").trim().slice(0, 120), message: "Saved." };
  },
  fallback: "Could not save your name.",
});

export const peopleTools: Tool[] = [listPeopleTool, addPersonTool, addAgentTool, setPersonTool, setMyNameTool];
