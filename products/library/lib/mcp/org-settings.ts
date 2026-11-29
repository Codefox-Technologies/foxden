/**
 * The organisation's settings over MCP (product owner: everything a screen does, a tool does): Settings,
 * Brand (`describe_brand`, `set_brand`), Company (`set_company_name`), Connections (`describe_connections`,
 * `set_fennec_manager`, `make_company_spaces`), Notifications' defaults for everyone (`set_notification_defaults`),
 * and Email's test message (`send_test_email`). Each is a manager's, as on screen, and runs the function
 * the screen runs (lib/render/brand.ts, lib/settings/company.ts, lib/integrations/fennec/*, lib/notifications/defaults.ts,
 * lib/suite/settings.ts, the delivery lane), which checks who may and audits it.
 *
 * What the screen keeps for a person stays a person's here: the company's name is changed by a person (the function
 * refuses an agent identity), and Ask's switch has no tool at all (describe_settings reads it): whether an AI answers
 * from the organisation's pages is a person's choice, on screen.
 */
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { fennecConnection, setDefaultManager } from "@/lib/integrations/fennec/settings";
import { makeSpacesForNamedCompanies } from "@/lib/integrations/fennec/client-spaces";
import { EMAIL_WHENS, organisationDefaults, setOrganisationDefaults, WAITING_EVERY, type DefaultsChange } from "@/lib/notifications/defaults";
import { TOPICS, type EmailWhen, type Topic } from "@/lib/notifications/topics";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { brandLogo, brandOf, logoMaxBytes, setBrand, setBrandLogo } from "@/lib/render/brand";
import { renameCompany } from "@/lib/settings/company";
import { workspaceAdminUrl } from "@/lib/settings/workspace";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import type { McpCtx } from "./auth";
import { ADMIN_ONLY, appUrl, json, refuse, viewerOf, type Tool } from "./answer";
import { bytesOf, CHANGE, firstWrong, keyedTool, OUTWARD, personalSpaceOf, READ, want } from "./kit";

const managerWhere = (what: string) => async (ctx: McpCtx) => (ctx.user.role !== "admin" ? ADMIN_ONLY(`Only a manager ${what}.`) : personalSpaceOf(ctx));

const brandOut = async (ctx: McpCtx) => {
  const b = await brandOf(getDb(), ctx.user.organisationId);
  return { name: b.name, own_name: b.ownName, company_name: b.organisationName, accent: b.accent, paper: b.paper, logo: b.logo ? { type: b.logo.type, sha256: b.logo.sha256 } : null };
};

const describeBrandTool: Tool = {
  def: {
    name: "describe_brand",
    title: "Read the organisation's brand",
    description:
      "What Settings, Brand shows: the name its PDFs carry (its own, or the company's), its accent colour (null for Vulpes' own), paper size, and whether it has a logo. With include_logo true the logo comes back as a file. Changes nothing. A manager changes it with set_brand.",
    inputSchema: { type: "object", properties: { include_logo: { type: "boolean", description: "true attaches the logo's image." } }, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    if (args.include_logo !== undefined && typeof args.include_logo !== "boolean") return refuse("invalid-argument", "include_logo is true or false.");
    const brand = await brandOut(ctx);
    if (args.include_logo === true) {
      const logo = await brandLogo(getDb(), ctx.user.organisationId);
      if (logo) return fileToolResult({ bytes: logo.bytes, mimeType: logo.type, fileName: `logo.${logo.type.split("/")[1] ?? "png"}`, url: appUrl("/settings/brand") }, { brand });
    }
    return json({ brand });
  },
};

const setBrandTool = keyedTool({
  name: "set_brand",
  title: "Set the organisation's brand",
  description:
    "For a manager, as Settings, Brand: the name PDFs carry (\"\" for the company's), the accent (#rrggbb, \"\" for Vulpes' own), the paper size (A4 or Letter), and the logo (logo_base64, a PNG, JPEG or WebP; remove_logo true takes it off). " +
    "Only what you send changes. PDFs made from now on wear it; those made before keep their look.",
  properties: {
    name: { type: "string", description: 'The name PDFs carry; "" for the company\'s name.' },
    accent: { type: "string", description: 'The accent colour as #rrggbb; "" for Vulpes\' own.' },
    paper: { type: "string", enum: ["A4", "Letter"], description: "The paper size PDFs print on." },
    logo_base64: { type: "string", description: "A new logo: a PNG, JPEG or WebP, as base64 (a foxden-file id works too)." },
    remove_logo: { type: "boolean", description: "true takes the logo off." },
  },
  required: [],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(want.str(a, "name"), want.str(a, "accent"), want.oneOf(a, "paper", ["A4", "Letter"]), want.str(a, "logo_base64"), want.bool(a, "remove_logo")) ??
    (a.logo_base64 !== undefined && a.remove_logo === true ? "Send logo_base64 or remove_logo, not both." : ["name", "accent", "paper", "logo_base64", "remove_logo"].some((k) => a[k] !== undefined) ? null : "Send what changes."),
  where: managerWhere("changes the brand"),
  run: async (ctx, a) => {
    const viewer = viewerOf(ctx);
    if (a.name !== undefined || a.accent !== undefined || a.paper !== undefined) {
      const now = await brandOf(getDb(), ctx.user.organisationId);
      await setBrand(getDb(), viewer, { name: a.name !== undefined ? (a.name as string) : now.ownName, accent: a.accent !== undefined ? (a.accent as string) : now.accent, paper: (a.paper as string | undefined) ?? now.paper });
    }
    if (a.remove_logo === true) await setBrandLogo(getDb(), viewer, null);
    if (typeof a.logo_base64 === "string") {
      const bytes = bytesOf(a.logo_base64, "logo_base64", logoMaxBytes());
      if (typeof bytes === "string") return refuse("invalid-argument", bytes);
      await setBrandLogo(getDb(), viewer, bytes);
    }
    return { brand: await brandOut(ctx), message: "Saved. PDFs made from now on wear it." };
  },
  fallback: "Could not save the brand.",
});

const setCompanyNameTool = keyedTool({
  name: "set_company_name",
  title: "Rename the company",
  description:
    "For a manager, as Settings, Company, on a Vulpes running alone: the company's name, which emails, rooms and PDFs use. Connected to Foxden Admin the name is Admin's, for every product, and this is refused. Changed by a person: an agent identity is refused.",
  properties: { name: { type: "string", description: "The company's name." } },
  required: ["name"],
  annotations: CHANGE,
  check: (a) => want.str(a, "name", true),
  where: managerWhere("changes the company's name"),
  run: async (ctx, a) => {
    if (workspaceAdminUrl()) return refuse("refused", "The company's name is set in Foxden Admin, for every product.", { url: workspaceAdminUrl() }, { fix: "Change it on Foxden Admin's Company page.", who: "admins" });
    const changed = await renameCompany(getDb(), viewerOf(ctx), a.name as string);
    return { name: (a.name as string).trim().replace(/\s+/g, " "), changed, message: changed ? "Saved. Emails, rooms and PDFs use the new name from now on." : "Nothing changed." };
  },
  fallback: "Could not change the company's name.",
});

const describeConnectionsTool: Tool = {
  def: {
    name: "describe_connections",
    title: "Read how Vulpes works with Fennec",
    description:
      "For a manager, as Settings, Connections: whether Fennec is paired, who manages the spaces its companies make (chosen, or the first manager), the people who may, the space type linked to Fennec companies, how many spaces are linked, how many named companies have no space yet, documents moved, and companies Fennec ended lately. " +
      "Links into other products are describe_settings'. Changes nothing.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx) => {
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager reads how Vulpes works with Fennec.");
    const v = await fennecConnection(getDb(), viewerOf(ctx));
    return json({
      fennec: {
        origin: v.origin,
        manager: v.manager ? { user_id: v.manager.id, name: v.manager.name, chosen: v.chosenId !== null } : null,
        people: v.people.map((p) => ({ user_id: p.id, name: p.name, email: p.email })),
        company_type: v.companyType,
        linked_spaces: v.linkedSpaces,
        companies_without_space: v.companiesWithoutSpace,
        documents_moved: v.documentsMoved,
        ended: v.ended,
      },
    });
  },
};

const setFennecManagerTool = keyedTool({
  name: "set_fennec_manager",
  title: "Choose who manages the spaces Fennec makes",
  description: "For a manager, as Settings, Connections: the person who manages each new space Fennec's companies make (an active person here), or null for the first manager. Spaces made before keep their managers.",
  properties: { user_id: { type: ["string", "null"], description: "The person (describe_connections' people), or null for the first manager." } },
  required: ["user_id"],
  annotations: CHANGE,
  check: (a) => (a.user_id === null || (typeof a.user_id === "string" && a.user_id) ? null : "user_id is a person's id, or null."),
  where: managerWhere("chooses who manages the spaces Fennec makes"),
  run: async (ctx, a) => {
    await setDefaultManager(getDb(), viewerOf(ctx), (a.user_id as string | null) || null);
    return { user_id: a.user_id as string | null, message: `Saved. New spaces Fennec makes are managed by ${a.user_id ? "the person you chose" : "the first manager"}.` };
  },
  fallback: "Could not save who manages the spaces Fennec makes.",
});

const makeCompanySpacesTool = keyedTool({
  name: "make_company_spaces",
  title: "Make a space for every company Fennec named",
  description: "For a manager, as Settings, Connections: a space, in the type linked to Fennec companies, for every company Fennec has named that has none yet. Answers how many were made.",
  properties: {},
  required: [],
  annotations: CHANGE,
  where: managerWhere("makes the spaces for Fennec's companies"),
  run: async (ctx) => {
    const made = await makeSpacesForNamedCompanies(getDb(), viewerOf(ctx));
    return { made: made.length, companies: made.map((m) => ({ company_id: m.companyId, outcome: m.outcome })), message: made.length ? `Done: ${made.length} ${made.length === 1 ? "company has its space" : "companies have their spaces"} now.` : "Every company Fennec has named has its space already." };
  },
  fallback: "Could not make the spaces for Fennec's companies.",
});

const defaultsOut = async (ctx: McpCtx) => {
  const d = await organisationDefaults(getDb(), ctx.user.organisationId);
  return { digest_hour: d.digestHour, time_zone: d.timeZone, topics: d.choices, waiting_summary: d.waitingEvery, waiting_overdue_days: d.waitingOverdueDays, set: d.set };
};

const setNotificationDefaultsTool = keyedTool({
  name: "set_notification_defaults",
  title: "Set everyone's notification defaults",
  description:
    `For a manager, as Settings, Notifications' defaults: what people who have not chosen for themselves get. topics, each topic (${TOPICS.join(", ")}) with inbox (true or false) and email (${EMAIL_WHENS.join(", ")}); ` +
    `digest_hour (0 to 23) and time_zone (IANA); waiting_summary (${WAITING_EVERY.join(", ")}) and waiting_overdue_days. Only what you send changes. Answers the defaults now.`,
  properties: {
    topics: { type: "object", description: "Per topic: { inbox: boolean, email: now | digest | off }." },
    digest_hour: { type: "number", description: "The digest's hour, 0 to 23." },
    time_zone: { type: "string", description: "The organisation's time zone (IANA), such as Europe/London." },
    waiting_summary: { type: "string", enum: [...WAITING_EVERY], description: "How often everyone is told what waits for them." },
    waiting_overdue_days: { type: "number", description: "Days after which a waiting item is marked as waiting long." },
  },
  required: [],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(
      a.topics === undefined || (typeof a.topics === "object" && a.topics !== null && !Array.isArray(a.topics)) ? null : "topics is an object of topic: { inbox, email }.",
      want.int(a, "digest_hour", 0, 23),
      want.str(a, "time_zone"),
      want.oneOf(a, "waiting_summary", WAITING_EVERY),
      want.int(a, "waiting_overdue_days", 1),
    ),
  where: managerWhere("changes everyone's defaults"),
  run: async (ctx, a) => {
    const now = await organisationDefaults(getDb(), ctx.user.organisationId);
    const change: DefaultsChange = {};
    if (a.topics) {
      change.choices = {};
      for (const [topic, c] of Object.entries(a.topics as Record<string, { inbox?: unknown; email?: unknown }>)) {
        if (!(TOPICS as readonly string[]).includes(topic)) return refuse("invalid-argument", `A topic is one of ${TOPICS.join(", ")}.`);
        const was = now.choices[topic as Topic];
        change.choices[topic as Topic] = { inbox: typeof c?.inbox === "boolean" ? c.inbox : was.inbox, email: (c?.email as EmailWhen | undefined) ?? was.email };
      }
    }
    if (a.digest_hour !== undefined) change.digestHour = a.digest_hour as number;
    if (a.time_zone !== undefined) change.timeZone = a.time_zone as string;
    if (a.waiting_summary !== undefined) change.waitingEvery = a.waiting_summary as DefaultsChange["waitingEvery"];
    if (a.waiting_overdue_days !== undefined) change.waitingOverdueDays = a.waiting_overdue_days as number;
    if (Object.keys(change).length) await setOrganisationDefaults(getDb(), viewerOf(ctx), change);
    return { defaults: await defaultsOut(ctx), message: Object.keys(change).length ? "Saved. People who have not chosen for themselves get these." : "Nothing changed." };
  },
  fallback: "Could not save everyone's defaults.",
});

const sendTestEmailTool = keyedTool({
  name: "send_test_email",
  title: "Send a test email to yourself",
  description: "For a manager, as Settings, Email, on a Vulpes running alone: a test message to the manager's own address, through the delivery lane, to check mail is set up. It should arrive within a minute.",
  properties: {},
  required: [],
  annotations: OUTWARD,
  where: managerWhere("sends a test message"),
  run: async (ctx, a) => {
    if (!mailConfig()) return refuse("refused", "Email is not set up on this box.", {}, { fix: "Whoever runs this server sets up mail (or connects Foxden Admin, which shows it for every product).", who: "operator" });
    const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, ctx.user.id));
    await enqueueDelivery(getDb(), "library.deliver.email.test", { organisationId: ctx.user.organisationId, to: me!.email }, { idempotencyKey: `test:${ctx.user.id}:mcp:${a.idempotency_key as string}` });
    return { to: me!.email, message: `Sent to ${me!.email}. It should arrive within a minute.` };
  },
  fallback: "Could not send the test message.",
});

export const orgSettingsTools: Tool[] = [describeBrandTool, setBrandTool, setCompanyNameTool, describeConnectionsTool, setFennecManagerTool, makeCompanySpacesTool, setNotificationDefaultsTool, sendTestEmailTool];
