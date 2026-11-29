import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import { appIdSchema, type AppId } from "@codefox/shared/contracts/events.ts";
import { AppLimitsRefused } from "@/modules/llm/limits";
import { BrandRefused } from "@/modules/brand/service";
import { DirectoryRefused } from "@/modules/directory/service";
import { EvaluatedModelRefused } from "@/modules/llm/evaluated";
import { GrantRefused } from "@/modules/grants/service";
import { IdentityRefused } from "@/modules/identities/service";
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

/**
 * What every console tool is built from: the argument readers, the shared parameter descriptions, and the three
 * constructors that are the only place a tool's read/write nature is stated. Moved out of `tools.ts` (
 * MCP parity) so the console's tools can live in more than one file and still be cut the same way.
 */

/**
 * Why creating administrators is the one thing this channel will not do.
 *
 * An MCP client is a language model reading untrusted text: a meeting
 * transcript through Arctic's MCP, a CRM note through Fennec's, a web page. The
 * damage a poisoned instruction can do here is bounded by what these tools can
 * reach, and every other operation is recoverable by an administrator: a bad
 * grant is revoked, a suspended person is unsuspended, a wrong org is fixed.
 *
 * `management` is the one that is not, because it is the power to keep the
 * access it just took: a second administrator can re-grant themselves faster
 * than anyone reads the audit log. Minting one stays a deliberate act in the
 * console, behind a session cookie and a human at a keyboard.
 *
 * This is one condition in one place. Removing it is a one-line change and a
 * conversation, not a refactor.
 */
export const ELEVATION_REFUSAL =
  "management grants cannot be changed over MCP: creating or removing an Owner " +
  "is a deliberate act on the console's Access page. Everything else " +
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

/** File bytes handed over as base64 (the gateway turns a `foxden-file:<id>` argument into base64). */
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

/** An app id the products' own contract accepts, never a raw string. */
export function app(args: Record<string, unknown>, key = "app"): AppId {
  const parsed = appIdSchema.safeParse(str(args, key));
  if (!parsed.success) {
    throw new BadArgument(
      `${key} must be one of ${appIdSchema.options.join(", ")}. Roles differ per app: ` +
        Object.entries(APP_ROLE_VOCABULARY)
          .map(([a, roles]) => `${a} → ${roles.join("|")}`)
          .join("; "),
    );
  }
  return parsed.data;
}

/** The elevation guard, applied wherever an app id chooses the target app. */
export function refuseManagement(target: AppId): string | null {
  return target === "management" ? ELEVATION_REFUSAL : null;
}

/** The ids a bulk tool was handed, as strings; anything else is refused. */
export function idList(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string" && v.trim())) {
    throw new BadArgument(`${key} is required and must be a non-empty array of ids.`);
  }
  return [...new Set((value as string[]).map((v) => v.trim()))];
}

/**
 * A refusal a service raises with a code (`GrantRefused`, `BrandRefused`, ...): every class a console service throws
 * for a business rule, so a tool answers it in words rather than crashing.
 */
const CODED_REFUSALS = [
  IdentityRefused,
  GrantRefused,
  OrgRefused,
  InvitationRefused,
  SubscriptionRefused,
  BrandRefused,
  DirectoryRefused,
  RoutingPolicyRefused,
  EvaluatedModelRefused,
  AppLimitsRefused,
  SignInChoiceRefused,
  ProfileRefused,
];

/**
 * A service refusal: a bad argument, an unknown id, a rule the console
 * enforces, is an answer for the model to read and act on, not a crash. Each
 * constructor wraps its handler so these come back as `isError` results with
 * the refusal's code, while anything else still throws (and is logged and
 * audited as `tool_threw`).
 */
export const asAnswers =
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
 * The refusal every write gives the playground's demo visitor unless it is marked `demoMayUse`: the same person
 * and the same words as the console's forms (`modules/signin/demo-door.ts`). Everyone else gets `null`.
 */
const demoKeepsOff = (caller: { email: string }) =>
  isDemoVisitor(caller) ? { code: "demo_keeps_off", text: DEMO_KEEPS_OFF } : null;

// The constructors below are the ONLY place a tool's read/write nature is
// stated. `write` is the authorization flag (management:owner sees these);
// `annotations` is the advisory hint a client uses to decide what to confirm.
// Deriving both from one call means they cannot drift apart: the failure mode
// where a tool is gated as a write but still advertises readOnlyHint: true.
//
// openWorldHint is false except where a tool reaches past this console's own
// database: grant_app pushes an invitation into the target product
// (`inviteIntoProduct`). invite_person mints a URL rather than sending mail.

export const read = (def: McpTool["def"], handler: McpTool["handler"]): McpTool => ({
  def: { ...def, annotations: { readOnlyHint: true, openWorldHint: false } },
  write: false,
  handler: asAnswers(handler),
});

/**
 * A read the console draws only for an Owner (Events, Assistants' controls, the server's settings and jobs): it
 * changes nothing, so it is not a write, and a `management:member` who calls it is answered with the refusal the
 * page gives them rather than the rows.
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
 * A write that takes something away: a revocation, a suspension, an offboard.
 *
 * Every one declares a confirm gate: `arg` names what the caller echoes, and
 * `expect` (default: that argument's value) may return `null` for a call that
 * takes nothing away. The `confirm` property is added to the input schema
 * here, so no tool can declare the gate without advertising it.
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

// The parameters most tools share, described once so every schema says the
// same thing about where an id comes from and which words an app accepts.
export const IDENTITY_ID = { type: "string", description: "Identity id (idn_…), from list_people." } as const;
export const ORG_ID = { type: "string", description: "Organization id (org_…), from list_organizations." } as const;
export const APP_ID = {
  type: "string",
  enum: [...appIdSchema.options],
  description:
    "The product's app id: recall is Arctic, communications is Culpeo, management is this console.",
} as const;
export const ROLE = {
  type: "string",
  description:
    "The role in the target app's own vocabulary: " +
    Object.entries(APP_ROLE_VOCABULARY)
      .map(([a, roles]) => `${a}: ${roles.join("|")}`)
      .join("; ") +
    ".",
} as const;
export const LIMIT = { type: "integer", minimum: 1, maximum: 500, description: "Max rows (default 100, max 500)." } as const;
