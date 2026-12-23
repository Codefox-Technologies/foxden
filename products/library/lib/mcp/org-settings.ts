/**
 * The organisation's settings over MCP: the brand (`describe_brand`, `set_brand`), Connections (`describe_connections`,
 * `set_fennec_manager`, `make_company_spaces`) and what everyone is told until they choose for themselves
 * (`set_notification_defaults`). Each is a manager's, as on screen, and runs the function the screen runs
 * (lib/render/brand.ts, lib/integrations/fennec/*, lib/notifications/defaults.ts, lib/suite/settings.ts), which checks
 * who may and audits it. The company's name is Foxden Admin's tool: these are served to its gateway alone, and the name
 * is Admin's then.
 *
 * Ask's switch has no tool (describe_settings reads it): whether an AI answers from the organisation's pages is a
 * person's choice, on screen.
 */
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { togetherSettings } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { fennecConnection, setDefaultManager } from "@/lib/integrations/fennec/settings";
import { makeSpacesForNamedCompanies } from "@/lib/integrations/fennec/client-spaces";
import { organisationDefaults, setOrganisationDefaults, WAITING_EVERY, type DefaultsChange } from "@/lib/notifications/defaults";
import { TOPIC_SPECS } from "@/lib/notifications/topics";
import { brandLogo, brandOf, logoMaxBytes, setBrand, setBrandLogo } from "@/lib/render/brand";
import { overCompany } from "@/lib/render/company-brand";
import { workspaceProfile } from "@/lib/settings/workspace";
import type { McpCtx } from "./auth";
import { ADMIN_ONLY, appUrl, json, refuse, viewerOf, type Tool } from "./answer";
import { bytesOf, CHANGE, firstWrong, keyedTool, personalSpaceOf, READ, want } from "./kit";

const managerWhere = (what: string) => async (ctx: McpCtx) => (ctx.user.role !== "admin" ? ADMIN_ONLY(`Only a manager ${what}.`) : personalSpaceOf(ctx));

const brandOut = async (ctx: McpCtx) => {
  const b = await brandOf(getDb(), ctx.user.organisationId);
  // The paper PDFs print on: Library's own where a manager chose one, else the company's from Foxden Admin, else A4.
  const paper = overCompany(b, (await workspaceProfile())?.brand ?? null).paper;
  return { name: b.name, own_name: b.ownName, company_name: b.organisationName, accent: b.accent, paper, logo: b.logo ? { type: b.logo.type, sha256: b.logo.sha256 } : null };
};

const describeBrandTool: Tool = {
  def: {
    name: "describe_brand",
    title: "Read the organisation's brand",
    description:
      "The name its PDFs carry (its own, or the company's), its accent colour (null for Vulpes' own), paper size, and whether it has a logo. With include_logo true the logo comes back as a file. Changes nothing. A manager changes it with set_brand.",
    inputSchema: { type: "object", properties: { include_logo: { type: "boolean", description: "true attaches the logo's image." } }, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    if (args.include_logo !== undefined && typeof args.include_logo !== "boolean") return refuse("invalid-argument", "include_logo is true or false.");
    const brand = await brandOut(ctx);
    if (args.include_logo === true) {
      const logo = await brandLogo(getDb(), ctx.user.organisationId);
      if (logo) return fileToolResult({ bytes: logo.bytes, mimeType: logo.type, fileName: `logo.${logo.type.split("/")[1] ?? "png"}`, url: appUrl("/settings/organisation") }, { brand });
    }
    return json({ brand });
  },
};

const setBrandTool = keyedTool({
  name: "set_brand",
  title: "Set the organisation's brand",
  description:
    "For a manager, as Settings, Company: the name PDFs carry (\"\" for the company's), the accent (#rrggbb, \"\" for Vulpes' own), the paper size (A4 or Letter, \"\" for the company's, else A4), and the logo (logo_base64, a PNG, JPEG or WebP; remove_logo true takes it off). " +
    "Only what you send changes. PDFs made from now on wear it; those made before keep their look.",
  properties: {
    name: { type: "string", description: 'The name PDFs carry; "" for the company\'s name.' },
    accent: { type: "string", description: 'The accent colour as #rrggbb; "" for Vulpes\' own.' },
    paper: { type: "string", enum: ["A4", "Letter", ""], description: 'The paper size PDFs print on; "" for the company\'s paper, else A4.' },
    logo_base64: { type: "string", description: "A new logo: a PNG, JPEG or WebP, as base64 (a foxden-file id works too)." },
    remove_logo: { type: "boolean", description: "true takes the logo off." },
  },
  required: [],
  annotations: CHANGE,
  check: (a) =>
    firstWrong(want.str(a, "name"), want.str(a, "accent"), want.oneOf(a, "paper", ["A4", "Letter", ""]), want.str(a, "logo_base64"), want.bool(a, "remove_logo")) ??
    (a.logo_base64 !== undefined && a.remove_logo === true ? "Send logo_base64 or remove_logo, not both." : ["name", "accent", "paper", "logo_base64", "remove_logo"].some((k) => a[k] !== undefined) ? null : "Send what changes."),
  where: managerWhere("changes the brand"),
  run: async (ctx, a) => {
    const viewer = viewerOf(ctx);
    if (a.name !== undefined || a.accent !== undefined || a.paper !== undefined) {
      const now = await brandOf(getDb(), ctx.user.organisationId);
      // Only what was sent changes: an unset paper stays unset (it follows the company's).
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
  // Each topic has one default for everyone now (lib/notifications/topics.ts); the digest's hour is the install's.
  return { digest_hour: togetherSettings().digestHour, time_zone: d.timeZone, topics: Object.fromEntries(TOPIC_SPECS.map((t) => [t.id, t.defaults])), waiting_summary: d.waitingEvery, waiting_overdue_days: d.waitingOverdueDays, set: d.set };
};

const setNotificationDefaultsTool = keyedTool({
  name: "set_notification_defaults",
  title: "Set everyone's notification defaults",
  description:
    `For a manager, what everyone is told until they choose for themselves: time_zone (IANA), waiting_summary (${WAITING_EVERY.join(", ")}) for how often people are told what waits for them, and waiting_overdue_days. Only what you send changes. ` +
    "Each topic now has one default for everyone and a person's own choice over it, and the digest goes at one hour for the whole install, so topics and digest_hour are answered and refused when sent. Answers the settings now.",
  properties: {
    topics: { type: "object", description: "No longer set per organisation: each topic has one default for everyone. Refused when sent." },
    digest_hour: { type: "number", description: "No longer set per organisation: the digest goes at the install's hour (LIBRARY_DIGEST_HOUR). Refused when sent." },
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
    if (a.topics !== undefined || a.digest_hour !== undefined)
      return refuse("refused", "Each topic has one default for everyone now, and the digest goes at one hour for the whole install, so neither is an organisation's to set.", {}, { fix: "A person chooses their own topics in the bell's settings; whoever runs the server sets LIBRARY_DIGEST_HOUR.", who: "operator" });
    const change: DefaultsChange = {};
    if (a.time_zone !== undefined) change.timeZone = a.time_zone as string;
    if (a.waiting_summary !== undefined) change.waitingEvery = a.waiting_summary as DefaultsChange["waitingEvery"];
    if (a.waiting_overdue_days !== undefined) change.waitingOverdueDays = a.waiting_overdue_days as number;
    if (Object.keys(change).length) await setOrganisationDefaults(getDb(), viewerOf(ctx), change);
    return { defaults: await defaultsOut(ctx), message: Object.keys(change).length ? "Saved. People who have not chosen for themselves get these." : "Nothing changed." };
  },
  fallback: "Could not save everyone's defaults.",
});

export const orgSettingsTools: Tool[] = [describeBrandTool, setBrandTool, describeConnectionsTool, setFennecManagerTool, makeCompanySpacesTool, setNotificationDefaultsTool];
