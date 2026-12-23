import { canManage } from "@/lib/auth/require";
import { HEAD } from "@/lib/brand/head";
import { adminPeopleUrl } from "@/lib/config/env";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { answer, levelOf, READ, type Tool } from "./kit";
import { MCP_SERVER_INFO } from "./server";
import { MCP_LIMIT } from "./suite-auth";

/** Here, or a page in Foxden Admin. */
const managedIn = (adminUrl: string | null) => (adminUrl ? { where: "Foxden Admin", url: adminUrl } : { where: HEAD.name });

const whoami: Tool = {
  def: {
    name: "whoami",
    title: "Who am I",
    description:
      "Describe this connection: the app, the person it acts as (user_id, name, email, level, whether an agent), " +
      "whether they can manage it, and where people, the company's name and updates are managed (here, or a page in " +
      "Foxden Admin). Call it first. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const { user } = ctx;
    const inAdmin = settingsInAdmin();
    return answer({
      app: { name: HEAD.name, description: HEAD.description },
      you: {
        user_id: user.id,
        name: user.name,
        email: user.email,
        level: levelOf(user.role),
        agent: user.kind === "agent",
        signs_in_with: user.passwordHash ? "password" : "company_sign_in",
      },
      can_manage: canManage(user),
      people_managed_in: managedIn(adminPeopleUrl()),
      company_managed_in: managedIn(inAdmin.company),
      updates_managed_in: managedIn(serverSetupUrl()),
      limits: { calls_per_minute: MCP_LIMIT.max },
      server: MCP_SERVER_INFO,
    });
  },
};

/** The bell and the bug report are Admin's tools, one set for every app (`GROWTH_GONE`). */
export const youTools: readonly Tool[] = [whoami];
