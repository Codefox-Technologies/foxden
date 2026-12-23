import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import { appIdSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { presentHere } from "@/lib/console-apps";
import { AppLimitsRefused } from "@/modules/llm/limits";
import { BrandRefused } from "@/modules/brand/service";
import { DirectoryRefused } from "@/modules/directory/service";
import { EvaluatedModelRefused } from "@/modules/llm/evaluated";
import { GrantRefused } from "@/modules/grants/service";
import { db } from "@/db/client";
import { IdentityRefused, findByEmail } from "@/modules/identities/service";
import { InvitationRefused } from "@/modules/invitations/service";
import { McpKeyRefused } from "@/modules/mcp-keys/service";
import { OrgRefused } from "@/modules/orgs/service";
import { ProfileRefused } from "@/modules/profile/service";
import { ProviderKeyRefused } from "@/modules/llm/keys";
import { RoutingPolicyRefused } from "@/modules/llm/policy";
import { SignInChoiceRefused } from "@/modules/signin/doors";
import { SubscriptionRefused } from "@/modules/suite-events/service";
import { DEMO_KEEPS_OFF, isDemoVisitor } from "@/modules/signin/demo-door";
import { toolError, type McpTool } from "./protocol";

/** The constructors here are the only place a tool's read/write nature is stated. */

/**
 * Why this channel never creates administrators. An MCP client is a model reading untrusted text, and every
 * other damage it can do an administrator can undo. `management` is the power to keep the access it took, so
 * minting one stays an act in the console, behind a session cookie and a person.
 */
export const ELEVATION_REFUSAL =
  "management grants cannot be changed over MCP: creating or removing an Owner " +
  "is a deliberate act on the console's People page. Everything else " +
  "about this person can be changed here.";

export class BadArgument extends Error {}

export function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new BadArgument(`${key} is required and must be a non-empty string.`);
  }
  return value.trim();
}

export function optionalStr(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new BadArgument(`${key} must be a string.`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function optionalBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new BadArgument(`${key} must be a boolean.`);
  return value;
}

/** A whole number argument, or undefined when absent; `null` passes through where the caller allows it. */
export function optionalInt(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) throw new BadArgument(`${key} must be a whole number.`);
  return value;
}

/** A number argument (dollars, say), or undefined when absent. */
export function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new BadArgument(`${key} must be a number.`);
  return value;
}

/** An identity id, from the id itself or the person's email address. */
export async function identityOf(value: string): Promise<string> {
  if (!value.includes("@")) return value;
  const found = await findByEmail(db, value);
  if (!found) throw new BadArgument(`Nobody here has the address ${value}. invite_person brings somebody new in; list_invitations shows who was invited and has not signed in.`);
  return found.id;
}

/** The gateway turns a `foxden-file:<id>` argument into base64. */
export function base64Arg(args: Record<string, unknown>, key: string): Uint8Array {
  const value = str(args, key).replace(/^data:[^,]*,/, "");
  if (!/^[A-Za-z0-9+/=\s_-]+$/.test(value)) throw new BadArgument(`${key} must be the file's bytes as base64.`);
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0) throw new BadArgument(`${key} is empty.`);
  return new Uint8Array(bytes);
}

export function limit(args: Record<string, unknown>, fallback: number, max: number): number {
  const value = args.limit;
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new BadArgument("limit must be a positive integer.");
  return Math.min(n, max);
}

/**
 * An app an apex does not place and this server lacks (`presentHere`) is named in no tool and granted to
 * nobody.
 */
const APPS_HERE: readonly AppId[] = appIdSchema.options.filter((id) => presentHere(id));
const ROLES_HERE = Object.entries(APP_ROLE_VOCABULARY).filter(([a]) => (APPS_HERE as readonly string[]).includes(a));

export function app(args: Record<string, unknown>, key = "app"): AppId {
  const parsed = appIdSchema.safeParse(str(args, key));
  if (!parsed.success || !APPS_HERE.includes(parsed.data)) {
    throw new BadArgument(
      `${key} must be one of ${APPS_HERE.join(", ")}. Roles differ per app: ` +
        ROLES_HERE.map(([a, roles]) => `${a} → ${roles.join("|")}`).join("; "),
    );
  }
  return parsed.data;
}

/** The elevation guard, applied wherever an app id chooses the target app. */
export function refuseManagement(target: AppId): string | null {
  return target === "management" ? ELEVATION_REFUSAL : null;
}

/** Every class a console service throws for a business rule, so a tool answers in words instead of crashing. */
const CODED_REFUSALS = [
  IdentityRefused,
  GrantRefused,
  OrgRefused,
  DirectoryRefused,
  InvitationRefused,
  SubscriptionRefused,
  BrandRefused,
  RoutingPolicyRefused,
  EvaluatedModelRefused,
  AppLimitsRefused,
  SignInChoiceRefused,
  ProfileRefused,
];

/**
 * A service refusal comes back as an `isError` result with its code, for the model to act on. Anything else
 * still throws, and is logged and audited as `tool_threw`.
 */
const asAnswers =
  (handler: McpTool["handler"]): McpTool["handler"] =>
  async (caller, args) => {
    try {
      return await handler(caller, args);
    } catch (error) {
      if (error instanceof BadArgument) return toolError(error.message);
      if (CODED_REFUSALS.some((refusal) => error instanceof refusal)) {
        const code = (error as { code?: unknown }).code;
        return toolError(typeof code === "string" ? `${code}: ${(error as Error).message}` : (error as Error).message);
      }
      if (error instanceof ProviderKeyRefused) return toolError(error.message);
      if (error instanceof McpKeyRefused) return toolError(`${error.reason}: ${error.message}`);
      throw error;
    }
  };

/**
 * Refuses every write by the demo's visitor unless it is marked `demoMayUse`, in the console's own words
 * (`modules/signin/demo-door.ts`).
 */
const demoKeepsOff = (caller: { email: string }) =>
  isDemoVisitor(caller) ? { code: "demo_keeps_off", text: DEMO_KEEPS_OFF } : null;

// The ONLY place a tool's read/write nature is stated: `write` is the authorization flag (management:owner),
// `annotations` is a hint to the client, and both come from one call so they cannot drift. openWorldHint is
// true only where a tool reaches past this database (grant_app, invite_person).

export const read = (def: McpTool["def"], handler: McpTool["handler"]): McpTool => ({
  def: { ...def, annotations: { readOnlyHint: true, openWorldHint: false } },
  write: false,
  handler: asAnswers(handler),
});

/**
 * A read the console draws only for an Owner: not a write, but a `management:member` who calls it gets the
 * page's refusal and never the rows.
 */
export const ownerRead = (def: McpTool["def"], handler: McpTool["handler"]): McpTool =>
  read(def, async (caller, args) =>
    caller.role === "owner"
      ? handler(caller, args)
      : toolError(
          `${def.name} reads what the console shows only to an Owner, and needs management:owner. ` +
            `You hold management:${caller.role}.`,
        ),
  );

export const write = (
  def: McpTool["def"],
  handler: McpTool["handler"],
  options: { openWorld?: boolean; demoMayUse?: boolean; selfService?: boolean } = {},
): McpTool => ({
  def: {
    ...def,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: options.openWorld === true },
  },
  write: true,
  ...(options.selfService ? { selfService: true } : {}),
  ...(options.demoMayUse ? {} : { refuseFor: demoKeepsOff }),
  handler: asAnswers(handler),
});

/**
 * Always has a confirm gate: `arg` names what the caller echoes, and `expect` may return `null` for a call
 * that takes nothing away. `confirm` is added to the input schema here, so no tool can have the gate without
 * advertising it.
 */
export const destructiveWrite = (
  def: McpTool["def"],
  confirm: { arg: string; expect?: (args: Record<string, unknown>) => string | null; describe?: string },
  handler: McpTool["handler"],
  options: { selfService?: boolean; demoMayUse?: boolean; openWorld?: boolean } = {},
): McpTool => {
  const schema = def.inputSchema as { properties?: Record<string, unknown> };
  return {
    def: {
      ...def,
      inputSchema: {
        ...def.inputSchema,
        properties: {
          ...schema.properties,
          confirm: {
            type: "string",
            description:
              confirm.describe ?? `Repeat the ${confirm.arg} value to confirm this irreversible action.`,
          },
        },
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: options.openWorld === true },
    },
    write: true,
    ...(options.selfService ? { selfService: true } : {}),
    ...(options.demoMayUse ? {} : { refuseFor: demoKeepsOff }),
    confirm: {
      arg: confirm.arg,
      expect:
        confirm.expect ??
        ((args) => (args[confirm.arg] === undefined ? null : String(args[confirm.arg]))),
    },
    handler: asAnswers(handler),
  };
};

export const NO_ARGS = { type: "object", properties: {}, additionalProperties: false } as const;

export const IDENTITY_ID = { type: "string", description: "Their identity id (idn_…, from list_people) or their email address." } as const;
export const ORG_ID = { type: "string", description: "Organization id (org_…), from list_organizations." } as const;
export const APP_ID = {
  type: "string",
  enum: [...APPS_HERE],
  description:
    "The product's app id: recall is Arctic, communications is Culpeo, management is this console.",
} as const;
export const ROLE = {
  type: "string",
  description:
    "The role in the target app's own vocabulary: " +
    ROLES_HERE.map(([a, roles]) => `${a}: ${roles.join("|")}`).join("; ") +
    ".",
} as const;
export const LIMIT = { type: "integer", minimum: 1, maximum: 500, description: "Max rows (default 100, max 500)." } as const;
