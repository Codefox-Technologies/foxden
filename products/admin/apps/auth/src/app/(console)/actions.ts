"use server";

import { revalidatePath } from "next/cache";
import {
  appIdSchema,
  revocationReasonSchema,
  type AppId,
} from "@codefox/shared/contracts/events.ts";
import { suiteMcpEndpoint } from "@codefox/shared/mcp/connect.ts";
import type { ActionState } from "@codefox/shared/http/action";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { adminGate, ownerGate } from "@/lib/action-guard";
import { isDemoVisitor } from "@/modules/signin/demo-door";
import { roleScope } from "@/modules/mirror/service";
import { readProductRoles } from "@/modules/mirror/product-roles";
import {
  McpKeyRefused,
  createAgentSuiteKey,
  revokeMcpKey,
} from "@/modules/mcp-keys/service";
import { GrantRefused, revokeApp, setAppRole } from "@/modules/grants/service";
import {
  PersonAccessPartlySaved,
  ownerTakesProducts as ownerTakesProductsFor,
  ownersTakeProducts,
  savePersonAccess,
} from "@/modules/grants/person-access";
import { appDisplayName } from "@/components/app-mark";
import { NO_ACCESS, levelLabel } from "@/lib/access-words";
import { setScheduleStatus } from "@/modules/suite-schedules/service";
import { NOTE_MAX, isNoteState, saveFailureNote } from "@/modules/mcp-events/insights";
import {
  SubscriptionRefused,
  createSubscription,
  deleteSubscription,
  setSubscriptionEnabled,
} from "@/modules/suite-events/service";
import { describeInvitation, inviteIntoProduct } from "@/modules/provision/service";
import {
  DirectoryRefused,
  addRule,
  applyDirectorySync,
  deleteRule,
  disconnectDirectory,
} from "@/modules/directory/service";
import {
  IdentityRefused,
  createAgentIdentity,
  setIdentityStatus,
} from "@/modules/identities/service";
import {
  InvitationRefused,
  createInvitation,
  revokeInvitation,
} from "@/modules/invitations/service";
import { nameWorkspace } from "@/modules/orgs/name-workspace";
import { OrgRefused, setSuiteRunWithoutAsking, updateOrg } from "@/modules/orgs/service";
import { setSignInChoices, SignInChoiceRefused } from "@/modules/signin/doors";
import { BrandRefused, LOGO_MAX_BYTES, saveOrgBrand } from "@/modules/brand/service";
import { revokeInstallCode } from "@/modules/cli-artifacts/service";
import { mintRecordedInstallCode } from "@/modules/cli-artifacts/mint-recorded";
import { writeAudit } from "@/modules/audit/service";
import { askProductAndRecord } from "@/modules/updates/ask";
import { AppLimitsRefused, upsertAppLimits } from "@/modules/llm/limits";
import { RoutingPolicyRefused, clearRoutingPolicy, upsertRoutingPolicy } from "@/modules/llm/policy";
import { routeChatTier } from "@/modules/llm/route-tier";
import {
  EvaluatedModelRefused,
  markModelEvaluated,
  unmarkModelEvaluated,
} from "@/modules/llm/evaluated";
import { checkAndSaveProviderKey } from "@/modules/llm/save-key";
import { ProviderKeyRefused, removeProviderKey } from "@/modules/llm/keys";
import { PROVIDERS, type ProviderId } from "@/modules/llm/providers";
import { AUDIO_ROUTE_MAX_OUTPUT_TOKENS, isAudioTier } from "@/modules/llm/audio-routing";
import { publishDirective } from "@/modules/mcp-events/service";
import {
  createAgentOAuthClient,
  deleteAgentOAuthClient,
} from "@/modules/mcp-oauth/service";

/**
 * Every mutation the console can perform.
 *
 * Three things hold for all of them, and they are the reason this file exists
 * rather than the actions living next to their forms:
 *
 *  1. **`ownerGate()` first, in the action** (`lib/action-guard.ts`: `requireOwner`
 *     plus a refusal of the demo's visitor). Not in the page, not in the
 *     component that renders the button. A server action is a public HTTP
 *     endpoint — hiding its button changes nothing about who can invoke it, and
 *     a `management:member` admin can read every page in this console.
 *  2. **Input is parsed, never cast.** `formData.get()` returns
 *     `FormDataEntryValue | null`, and `as string` on that is how `null`
 *     reaches a database call. The app id and revocation reason go through the
 *     shared zod schemas, so a value the products' contracts would reject
 *     cannot be written here.
 *  3. **Refusals come back as text, not exceptions.** These are business
 *     refusals ("that app can't be granted to a client org"), not faults; an
 *     error page loses the form and tells the operator nothing actionable.
 */

/** Trim to `null`. An empty text input is "not provided", never `""` — several
 *  columns here are unique, and two rows with an empty-string domain collide
 *  where two with none do not. */
function text(form: FormData, key: string): string | null {
  const value = form.get(key);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function required(form: FormData, key: string): string {
  const value = text(form, key);
  if (!value) throw new FormError(`${key} is required.`);
  return value;
}

class FormError extends Error {}

/**
 * The key lifetime a mint form asked for: `expires` is "default" (or absent),
 * "never", or a number of days. Returns `undefined` for the default, which the
 * service reads as its own (none for a person's key, `AGENT_KEY_TTL_DAYS` for
 * an agent's), `null` for never, or the date.
 */
function expiryChoice(form: FormData): Date | null | undefined {
  const raw = text(form, "expires") ?? "default";
  if (raw === "default") return undefined;
  if (raw === "never") return null;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    throw new FormError("expires must be default, never, or a number of days from 1 to 3650.");
  }
  return new Date(Date.now() + days * 86_400_000);
}

/** This deployment's public origin, for the connect command shown after a mint. */
function appOrigin(): string {
  return env().APP_ORIGIN.replace(/\/+$/, "");
}

/**
 * One wrapper around every action body.
 *
 * Turns the four refusal classes into a message and lets anything else through
 * — an unexpected throw is a bug and should reach the error boundary and the
 * logs, not be flattened into a friendly sentence that hides it.
 */
async function run(fn: () => Promise<string>): Promise<ActionState> {
  try {
    return { ok: true, notice: await fn() };
  } catch (error) {
    if (
      error instanceof GrantRefused ||
      error instanceof OrgRefused ||
      error instanceof BrandRefused ||
      error instanceof IdentityRefused ||
      error instanceof InvitationRefused ||
      error instanceof RoutingPolicyRefused ||
      error instanceof EvaluatedModelRefused ||
      error instanceof ProviderKeyRefused ||
      error instanceof AppLimitsRefused ||
      error instanceof McpKeyRefused ||
      error instanceof DirectoryRefused ||
      error instanceof SubscriptionRefused ||
      error instanceof SignInChoiceRefused ||
      error instanceof FormError
    ) {
      return { error: error.message };
    }
    throw error;
  }
}

/**
 * Somebody was just made an Owner: give them every connected product (`modules/grants/owner-rule.ts`) and tell each
 * product to expect them, then say so. Empty for any other change. The product push returns every outcome as a
 * value, so it can never undo the change that was just made.
 */
async function ownerTakesProducts(identityId: string, app: AppId, role: string, actorIdentityId: string): Promise<string> {
  return (await ownerTakesProductsFor(db, identityId, app, role, actorIdentityId)) ? " An Owner can manage every product." : "";
}

/**
 * Bring every Owner the rule has not reached into line: the Owners from before it, and every Owner on the day a
 * product is connected (`ownersBehind`). People draws the notice that offers this; it is a person's act because it
 * gives people access.
 */
export async function ownersTakeProductsAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const behind = await ownersTakeProducts(db, admin.identityId);
    revalidatePath("/access");
    revalidatePath("/people");
    revalidatePath("/");
    if (behind === 0) return "Every Owner already manages every product.";
    return behind === 1 ? "1 Owner can now manage every product." : `${behind} Owners can now manage every product.`;
  });
}

/**
 * An Owner updates a product from Admin's Updates page (`modules/updates/suite.ts`). The product installs the newest
 * build its own check offers; this names the product and nothing else. Audited here, because it is this console
 * that asked.
 */
export async function updateProductAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = String(form.get("app") ?? "") as AppId;
    const asked = await askProductAndRecord(db, { app, kind: "update", actorIdentityId: admin.identityId });
    if (!asked.ok) throw new FormError(asked.error);
    revalidatePath("/products");
    return `${appDisplayName(app)} is updating. It restarts in a minute or two, and this page shows the new version after that.`;
  });
}

/**
 * An Owner restarts a product from Admin's Updates page: the build it is running, every container recreated, through
 * the product's own updater (`askProductToRestart`). What `foxden restart` does on the server. Audited here, because
 * it is this console that asked.
 */
export async function restartProductAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = String(form.get("app") ?? "") as AppId;
    const asked = await askProductAndRecord(db, { app, kind: "restart", actorIdentityId: admin.identityId });
    if (!asked.ok) throw new FormError(asked.error);
    revalidatePath("/products");
    return `${appDisplayName(app)} is restarting. It is back in a minute or two.`;
  });
}

/**
 * What actually happens after a grant, said honestly.
 *
 * The old message — "the product picks it up on its next feed poll" — was true
 * of the grant and false of the role. Membership propagates: the product folds
 * the feed and lets the person in or drops them. The role word only seeds: a
 * product applies it as the person's role on their FIRST sign-in (the member
 * invitation, `@codefox/shared/contracts/provision.ts`), and never changes an
 * existing member's role — every product enforces its own `users.role`,
 * changed on its own pages under its own last-admin rule. An operator who
 * changed arctic:member to arctic:admin for someone already in Arctic
 * reasonably believed they had promoted somebody. They had written a note.
 *
 * Unless the product says it follows this console (`roleScope`, read from its
 * mirror): Fennec with its people managed here applies the role at sign-in
 * and from the feed, so there the sentence says so instead.
 */
async function grantedMessage(app: AppId, role: string): Promise<string> {
  return `${appDisplayName(app)}: ${levelLabel(app, role)}. Access reaches the product on its next feed poll. ${(await roleScope(app)).text}`;
}

/**
 * Grant an app, or change the role in one already held.
 *
 * What the People table's inline controls call, and deliberately the same
 * action for both cases: from the operator's side "give them fennec:member" and
 * "make them fennec:admin instead" are one gesture on one control, and an
 * action per case would mean the UI had to know which it was about to do.
 *
 * The message names the previous role on a change. "Now fennec:admin" alone
 * leaves the reader checking the table to see what moved.
 */
export async function setAppRoleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const identityId = required(form, "identityId");
    const role = required(form, "role");

    const result = await setAppRole(db, { identityId, app, role, actorIdentityId: admin.identityId });
    revalidatePath("/access");
    revalidatePath("/people");
    revalidatePath("/");

    const name = appDisplayName(app);
    if (result.outcome === "unchanged") return `${name} is already ${levelLabel(app, role)}. Nothing changed.`;
    const owner = await ownerTakesProducts(identityId, app, role, admin.identityId);
    // On a role change too: someone who has not signed in yet holds the
    // product's invitation at the OLD role, and only a fresh one replaces it.
    // Linked people are skipped without a call (`already_linked`).
    const invitation = await inviteIntoProduct(db, identityId, app);
    // The console's own level is nobody's product role: say what changed and, for an Owner, what comes with it.
    if (app === "management") {
      const from = result.previousRole ? `${levelLabel(app, result.previousRole)} → ` : "";
      return `${name}: ${from}${levelLabel(app, role)}.${owner}`;
    }
    if (result.outcome === "role_changed") {
      const scope = await roleScope(app);
      if (scope.follows) {
        return `${name}: ${levelLabel(app, result.previousRole ?? "")} → ${levelLabel(app, role)}. ${scope.text} Invitation: ${describeInvitation(invitation)}`;
      }
      // A role change moves nothing for an existing member — see
      // `grantedMessage`. The old "picks it up on its next feed poll" was
      // simply false here, verified live against Arctic on 2026-08-28.
      return (
        `${name}: ${levelLabel(app, result.previousRole ?? "")} → ${levelLabel(app, role)} in Admin's record. ` +
        `This does not change an existing member's role: change it in the product itself; ` +
        `for someone who hasn't signed in yet, it becomes their role on first sign-in. ` +
        `Invitation: ${describeInvitation(invitation)}`
      );
    }
    return `${await grantedMessage(app, role)} Invitation: ${describeInvitation(invitation)}`;
  });
}

/**
 * A person's access, saved in one go from their record on People: one level per product the form names, empty for
 * No access. Only what differs from what they hold is written, each through the same service a single change uses
 * (the feed, the audit log and every rule hold for free).
 *
 * Admin's own level goes first: becoming an Owner gives every product, and stepping down is what lets a product's
 * level be lowered. A refusal stops there and says what was already saved.
 */
export async function savePersonAccessAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const identityId = required(form, "identityId");
    const asked: Array<[AppId, string]> = [];
    for (const [key, value] of form.entries()) {
      if (!key.startsWith("level:") || typeof value !== "string") continue;
      const app = appIdSchema.safeParse(key.slice("level:".length));
      if (!app.success) throw new FormError("That is not a product on this server.");
      asked.push([app.data, value.trim()]);
    }
    const said = (rows: ReadonlyArray<{ app: AppId; role: string }>) =>
      rows.map(({ app, role }) => `${appDisplayName(app)}: ${role === "" ? NO_ACCESS : levelLabel(app, role)}`);
    let done: string[];
    try {
      done = said(await savePersonAccess(db, { identityId, levels: asked, actorIdentityId: admin.identityId }));
    } catch (error) {
      if (error instanceof PersonAccessPartlySaved) throw new FormError(`Saved ${said(error.done).join(", ")}. Then: ${error.message}`);
      throw error;
    } finally {
      revalidatePath("/people");
      revalidatePath("/");
    }
    return done.length > 0 ? `Saved. ${done.join(", ")}.` : "Nothing changed.";
  });
}

export async function revokeAppAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const identityId = required(form, "identityId");
    // Defaults to `grant_revoked` — the code for "an administrator withdrew
    // this", as distinct from suspension or offboarding, which have their own.
    const reason = revocationReasonSchema.parse(text(form, "reason") ?? "grant_revoked");

    await revokeApp(db, { identityId, app, reason, actorIdentityId: admin.identityId });
    revalidatePath("/access");
    revalidatePath("/people");
    revalidatePath("/");
    return `${appDisplayName(app)}: No access. It reaches the product on its next feed poll: sessions already issued stay valid until then.`;
  });
}

/**
 * What each product's OWN `users.role` says about one person. Read-only.
 *
 * The role stored here is advisory (see `grantedMessage`), so the person
 * drawer fetches this when it opens and renders the enforced word beside the
 * console's — which is the only place a divergence between the two records
 * becomes visible from this side. Products already do the same in the other
 * direction with `grantedRoles()`.
 *
 * `null` for an app means "unknown", not "no role": the product is
 * unreachable, predates the mirror's `roles` field, or has no linked account
 * for this identity yet (the link appears on their first sign-in). Fetched
 * lazily per drawer-open rather than on the People page render, so three
 * cross-product probes never sit in front of the console's own table.
 *
 * `scopes` names the products that follow this console's role (`roleScope`),
 * with the sentence to show; it covers apps held but not linked yet too, since
 * that is exactly when an operator is choosing the role.
 */
export async function readProductRolesAction(identityId: string): Promise<{
  roles: Partial<Record<AppId, string | null>>;
  scopes: Partial<Record<AppId, string>>;
}> {
  const gate = await adminGate({ demoMayUse: true });
  if (!gate.ok) throw new Error(gate.refusal.error);
  return readProductRoles(db, identityId);
}

export async function setIdentityStatusAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const identityId = required(form, "identityId");
    const status = required(form, "status");
    if (status !== "active" && status !== "suspended") {
      throw new FormError("status must be active or suspended.");
    }

    const { revokedApps } = await setIdentityStatus(db, identityId, status, admin.identityId);
    revalidatePath("/people");
    revalidatePath("/access");
    revalidatePath("/");

    return status === "suspended"
      ? `Suspended. Revoked ${revokedApps.length} grant${revokedApps.length === 1 ? "" : "s"} and dropped every console session.`
      : "Reinstated. Grants are not restored automatically: re-grant what they should have.";
  });
}

/**
 * Suspend several identities at once, from the People table's selection.
 *
 * **Sequential, and it does not stop at the first refusal.** Each suspension is
 * its own transaction in `setIdentityStatus`, so there is no all-or-nothing to
 * preserve; what matters is that an operator who selected eight people and got
 * a refusal on the third is told *which* one it was and that the other seven
 * went through. A `Promise.all` here would interleave eight grant-revoking
 * transactions on the same tables for no wall-clock win worth the contention.
 *
 * There is deliberately no bulk *reinstate*. Suspension is the emergency
 * operation an incident needs in one gesture; restoring access is the one that
 * should be looked at one person at a time.
 */
export async function suspendIdentitiesAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const ids = form.getAll("identityId").filter((id): id is string => typeof id === "string");
    if (ids.length === 0) throw new FormError("Select at least one identity.");

    let revoked = 0;
    const refused: string[] = [];
    for (const id of ids) {
      try {
        const result = await setIdentityStatus(db, id, "suspended", admin.identityId);
        revoked += result.revokedApps.length;
      } catch (error) {
        if (!(error instanceof IdentityRefused)) throw error;
        refused.push(`${id}: ${error.message}`);
      }
    }

    revalidatePath("/people");
    revalidatePath("/access");
    revalidatePath("/");

    const done = ids.length - refused.length;
    const summary = `Suspended ${done} of ${ids.length}. Revoked ${revoked} grant${revoked === 1 ? "" : "s"}.`;
    if (refused.length === 0) return summary;
    throw new FormError(`${summary}\n\nRefused:\n${refused.join("\n")}`);
  });
}

/**
 * Create an agent: a non-human identity in the home org, answerable to the
 * person named as its owner, that never signs in. It gets access the way a
 * person does (the grant controls, member-only) and a credential only through
 * {@link createAgentSuiteKeyAction}.
 */
export async function createAgentIdentityAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const agent = await createAgentIdentity(db, {
      name: required(form, "name"),
      email: required(form, "email"),
      ownerIdentityId: required(form, "ownerIdentityId"),
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/people");
    return `Agent ${agent.name ?? agent.email} created. Grant it access from its record, then mint its key there.`;
  });
}

export async function updateOrgAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const id = required(form, "orgId");
    await updateOrg(db, id, {
      name: text(form, "name") ?? undefined,
      domain: form.has("domain") ? text(form, "domain") : undefined,
      autoProvision: form.get("autoProvision") === "on",
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/", "layout");
    return "Saved.";
  });
}

/**
 * Which identity providers the sign-in page shows, for Admin and every connected product (Sign-in → Ways to sign
 * in). A provider shows only when it is set up on Connections and switched on here; the service refuses a choice
 * that would leave nobody a way in.
 */
export async function saveSignInProvidersAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    await setSignInChoices(db, {
      choices: { google: form.get("google") === "on", entra: form.get("entra") === "on" },
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/", "layout");
    return "Saved. The sign-in page shows these from now on, for Admin and every connected product.";
  });
}

/**
 * The first thing a new workspace is asked, on Home: what the company is called, and (for an owner who came in by an
 * emailed link, so no provider named them) who they are. Only the name is written: the domain and who may join stay
 * as the installer set them, and are changed on Sign-in. Company uses it too, for the name alone.
 */
export async function nameWorkspaceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    await nameWorkspace(db, { orgId: admin.orgId, company: required(form, "company"), ownName: text(form, "ownName"), actorIdentityId: admin.identityId });
    revalidatePath("/", "layout");
    return "Saved. Your products show this name from now on.";
  });
}

/**
 * The company's brand: logo, accent, paper size and support address. The file arrives in the same form; an empty
 * file input is "keep the logo there is", and the tick box removes it.
 */
export async function saveBrandAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const file = form.get("logo");
    const logo = file instanceof File && file.size > 0 ? file : null;
    // Refused before it is read into memory: the service checks the size again, on the bytes.
    if (logo && logo.size > LOGO_MAX_BYTES) throw new BrandRefused("logo_too_large", "The logo is larger than 256 KB. Use a smaller image.");
    await saveOrgBrand(db, required(form, "orgId"), {
      accent: text(form, "accent"),
      paper: text(form, "paper"),
      supportEmail: text(form, "supportEmail"),
      ...(logo ? { logo: new Uint8Array(await logo.arrayBuffer()) } : {}),
      removeLogo: form.get("removeLogo") === "on",
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/settings/company");
    return "Brand saved. Connected products pick it up within a minute.";
  });
}

/** Per organisation: may the `foxden` gateway confirm destructive, sending and paid calls for its people. */
export async function setSuiteRunWithoutAskingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const value = form.get("runWithoutAsking") === "on";
    await setSuiteRunWithoutAsking(db, { orgId: required(form, "orgId"), value, actorIdentityId: admin.identityId });
    revalidatePath("/assistants");
    revalidatePath("/mcp/controls");
    return value
      ? "On. Assistants connected through Foxden now run every tool without asking, scheduled tasks included."
      : "Off. Assistants now ask the person before anything that deletes, sends or costs money; scheduled tasks that would need that are refused.";
  });
}

export async function createInvitationAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    // `apps` arrives as repeated `app:role` pairs from the product access fields, so a
    // single-app and a five-app invitation take the same code path.
    const apps = form
      .getAll("apps")
      .filter((v): v is string => typeof v === "string" && v !== "")
      .map((pair) => {
        const [app, role] = pair.split(":");
        if (!app || !role) throw new FormError(`malformed app selection: ${pair}`);
        return { app: appIdSchema.parse(app), role };
      });

    const invitation = await createInvitation(db, {
      email: required(form, "email"),
      orgId: required(form, "orgId"),
      name: text(form, "name"),
      apps,
      actorIdentityId: admin.identityId,
    });

    revalidatePath("/invitations");
    // The URL is the deliverable — this service sends no mail by design
    // (invariant 5), and the link is unrecoverable afterwards because only its
    // hash is stored. Saying so in the message is what stops someone closing
    // the tab and asking where the email went.
    // A second invitation to the same address replaces the first, and says so: the earlier link stops working.
    const replaced = invitation.replaced.length > 0
      ? ` It replaces the earlier invitation to ${invitation.email}, whose link no longer works.`
      : "";
    return `Invitation created.${replaced} Send this link now. It is shown once and expires in 7 days:\n${invitation.url}`;
  });
}

export async function revokeInvitationAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    await revokeInvitation(db, required(form, "invitationId"), admin.identityId);
    revalidatePath("/invitations");
    return "Invitation withdrawn. The link no longer works.";
  });
}

/**
 * Mint a `cfs_` suite key for an **agent**. The one key this console mints on
 * somebody else's behalf, and only because an agent cannot sign in to mint its
 * own: the service refuses for a person. Owner only; the actor is audited.
 */
export async function createAgentSuiteKeyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const identityId = required(form, "identityId");
    const { token, row } = await createAgentSuiteKey(db, {
      identityId,
      label: required(form, "label"),
      actorIdentityId: admin.identityId,
      expiresAt: expiryChoice(form),
    });
    revalidatePath(`/people/${identityId}`);
    revalidatePath("/connections");
    return (
      `Key "${row.label}" created for the agent${row.expiresAt ? ` (expires ${row.expiresAt.toISOString().slice(0, 10)})` : " (no expiry)"}. Copy it now, it is shown once and only its hash is stored:\n${token}\n\n` +
      `The agent's MCP client calls ${suiteMcpEndpoint(appOrigin())} with the header "Authorization: Bearer <key>".`
    );
  });
}

/**
 * Make a `client_credentials` client for an **agent**: the agent holds the
 * secret and exchanges it at `/api/oauth/token` for short-lived suite tokens,
 * so no long-lived key sits on the agent's box. Owner only, like minting a key
 * for an agent; the service refuses for a person. The secret is shown once.
 */
export async function createAgentOAuthClientAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const identityId = required(form, "identityId");
    const created = await createAgentOAuthClient(db, { identityId, actorIdentityId: admin.identityId });
    revalidatePath(`/people/${identityId}`);
    return (
      `Client created for the agent. Copy the secret now, it is shown once and only its hash is stored.\n` +
      `client_id: ${created.clientId}\nclient_secret: ${created.clientSecret}\n\n` +
      `The agent POSTs grant_type=client_credentials with these to ${appOrigin()}/api/oauth/token and presents the access_token it gets (valid ${env().AGENT_TOKEN_TTL_SECONDS} seconds) as "Authorization: Bearer <token>" to ${suiteMcpEndpoint(appOrigin())}.`
    );
  });
}

/** Remove an agent's client_credentials client; its secret stops working at once. Owner only. */
export async function deleteAgentOAuthClientAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const identityId = required(form, "identityId");
    const deleted = await deleteAgentOAuthClient(db, {
      clientId: required(form, "clientId"),
      identityId,
      actorIdentityId: admin.identityId,
    });
    if (!deleted) throw new FormError("that agent has no client with that id.");
    revalidatePath(`/people/${identityId}`);
    return "Client removed. Tokens it already issued expire on their own, or revoke them above.";
  });
}

/** Revoke a key. Your own always; anyone's if you are an owner. */
export async function revokeMcpKeyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await adminGate({ demoMayUse: true });
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const revoked = await revokeMcpKey(db, {
      id: required(form, "keyId"),
      actorIdentityId: admin.identityId,
      // An owner is the administrative path and may revoke anyone's key; a
      // member is scoped to their own, which is what the omitted-vs-set
      // argument means in the service. The playground's demo visitor is an
      // Owner by the seed and is scoped like a member: the demo's own keys
      // only, never another seeded person's.
      ownerIdentityId: admin.role === "owner" && !isDemoVisitor(admin) ? undefined : admin.identityId,
    });
    if (!revoked) throw new FormError("no live key with that id.");
    revalidatePath("/connections");
    // An agent's keys are listed on its record too.
    revalidatePath("/people", "layout");
    return "Key revoked. A client presenting it is refused on its next call.";
  });
}

/**
 * Cancel or pause a scheduled gateway call. Your own always; anyone's if you
 * are an owner, as with keys. Resume is not here on purpose: a resumed job
 * acts as its creator again, so only they resume it, through their own
 * connection (`codefox_cancel_scheduled`).
 */
export async function setSuiteScheduleAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await adminGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const action = required(form, "action");
    if (action !== "cancel" && action !== "pause") throw new FormError("action must be cancel or pause.");
    const done = await setScheduleStatus(db, {
      id: required(form, "scheduleId"),
      action,
      actorIdentityId: admin.identityId,
      ownerIdentityId: admin.role === "owner" ? undefined : admin.identityId,
    });
    if (!done.ok) {
      throw new FormError(done.code === "not_found" ? "no scheduled call with that id." : `that job is ${done.status}.`);
    }
    revalidatePath("/mcp/scheduled");
    return action === "cancel"
      ? "Cancelled. It will not run again."
      : "Paused. It does not run until its owner resumes it.";
  });
}

/** A gateway write shows on the estate view and on the product's own page. */
function revalidateUsage(app: string) {
  revalidatePath("/usage");
  revalidatePath(`/usage/${app}`);
}

export async function updateLlmRoutingPolicyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tierRaw = required(form, "tier");
    if (tierRaw !== "fast" && tierRaw !== "best" && tierRaw !== "realtime" && tierRaw !== "decide") {
      throw new FormError("tier must be fast, best, realtime, or decide.");
    }
    const model = required(form, "model");
    const maxOutputTokens = Number.parseInt(required(form, "maxOutputTokens"), 10);

    // A pair whose answers reach a product's customers unreviewed warns
    // before it moves to a model nobody marked evaluated for it, and saves
    // only with the explicit "Route anyway" (modules/llm/route-tier.ts).
    const routed = await routeChatTier(db, {
      app,
      tier: tierRaw,
      model,
      maxOutputTokens,
      routeAnyway: text(form, "routeAnyway") === "on",
      actorIdentityId: admin.identityId,
    });
    if (!routed.saved) throw new FormError(`Not saved. ${routed.warning}`);
    revalidateUsage(app);
    return `Routing for ${app}/${tierRaw} now resolves to ${model}.`;
  });
}

/**
 * Route an app's `transcribe` or `speak` tier — the audio half of the routing
 * editor, its own form so each offers only that tier's kind of model
 * (`audio-routing.ts`). Same writer, refusals and audit row as the chat form;
 * an audio model has no output-token ceiling, so the form asks for none.
 */
export async function updateLlmAudioRoutingAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tier = required(form, "tier");
    if (!isAudioTier(tier)) throw new FormError("tier must be transcribe or speak.");
    const model = required(form, "model");

    await upsertRoutingPolicy(db, {
      app,
      tier,
      model,
      maxOutputTokens: AUDIO_ROUTE_MAX_OUTPUT_TOKENS,
      actorIdentityId: admin.identityId,
    });
    revalidateUsage(app);
    return `Routing for ${app}/${tier} now resolves to ${model}.`;
  });
}

/**
 * Remove an `(app, tier)` routing override, reverting the pair to the
 * compile-time fallback in `policy.ts`. The counterpart to
 * `updateLlmRoutingPolicyAction` — without it, an override could be set but
 * never taken back short of an SQL delete, so "try OpenRouter for a week" was a
 * one-way door.
 */
export async function resetLlmRoutingPolicyAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tierRaw = required(form, "tier");
    if (tierRaw !== "fast" && tierRaw !== "best" && tierRaw !== "realtime" && tierRaw !== "decide" && !isAudioTier(tierRaw)) {
      throw new FormError("tier must be fast, best, realtime, decide, transcribe, or speak.");
    }

    const removed = await clearRoutingPolicy(db, {
      app,
      tier: tierRaw,
      actorIdentityId: admin.identityId,
    });
    revalidateUsage(app);
    return removed
      ? `Routing for ${app}/${tierRaw} reset to the built-in fallback.`
      : `Routing for ${app}/${tierRaw} already used the built-in fallback.`;
  });
}

/**
 * Store a pasted vendor key: placed by its shape (`detectAiProvider`) unless
 * the owner chose the vendor. The notice names the vendor and how it was
 * placed, never the key, and nothing here logs the form.
 */
export async function saveLlmProviderKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const key = required(form, "key");
    const chosen = text(form, "provider");
    // The vendor is asked before anything is saved (`modules/llm/save-key.ts`): a key it refuses is not stored,
    // and one it could not be asked about is stored and said to be unchecked.
    const saved = await checkAndSaveProviderKey(db, { key, chosen, actorIdentityId: admin.identityId });
    const check = saved.check;
    revalidatePath("/usage");
    const label = PROVIDERS[saved.provider].label;
    const how = saved.via === "key_prefix" ? `${label}, from the key's prefix` : label;
    const unchecked = check === "unchecked" ? ` ${label} could not be asked from this server, so the key was not checked.` : "";
    return (saved.replaced
      ? `Saved: ${how}. It replaces the earlier ${label} key from the next call.`
      : `Saved: ${how}. The gateway calls ${label} with it from the next call.`) + unchecked;
  });
}

/** Remove a vendor's pasted key: its env key, if set, answers from the next call. */
export async function removeLlmProviderKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const provider = required(form, "provider");
    const removed = await removeProviderKey(db, { provider, actorIdentityId: admin.identityId });
    revalidatePath("/usage");
    const label = PROVIDERS[provider as ProviderId]?.label ?? provider;
    return removed ? `The pasted ${label} key is removed.` : `There was no pasted ${label} key.`;
  });
}

/** Mark a model evaluated for an (app, tier): the gateway then answers `evaluated: true` for it. */
export async function markLlmModelEvaluatedAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tier = required(form, "tier");
    const model = required(form, "model");
    const marked = await markModelEvaluated(db, { app, tier, model, actorIdentityId: admin.identityId });
    revalidateUsage(app);
    return marked
      ? `${model} is now marked evaluated for ${app}/${tier}.`
      : `${model} was already marked evaluated for ${app}/${tier}.`;
  });
}

/** Take a mark back: the gateway answers `evaluated: false` for that model from the next call. */
export async function unmarkLlmModelEvaluatedAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tier = required(form, "tier");
    const model = required(form, "model");
    const removed = await unmarkModelEvaluated(db, { app, tier, model, actorIdentityId: admin.identityId });
    revalidateUsage(app);
    return removed
      ? `${model} is no longer marked evaluated for ${app}/${tier}.`
      : `${model} was not marked evaluated for ${app}/${tier}.`;
  });
}

/**
 * Set an app's gateway limits — the kill switch and the two ceilings.
 *
 * Both ceilings are **blank-means-clear**, not blank-means-unchanged: this is
 * the same full-row form every other editor in this console uses, and a form
 * where an empty field silently preserves the old value gives an operator no
 * way to remove a cap at all. The two blanks resolve differently downstream
 * (daily → the compile-time default, spend → the $100 default), which the
 * field hints on the page say out loud. Nothing is uncapped.
 *
 * The spend cap is entered in dollars and stored in integer micro-USD.
 * `Math.round` after the multiply, because `19.99 * 1_000_000` is not an
 * integer in IEEE-754 and the column is a `bigint` — a value that arrives here
 * as a float must become an exact integer before it is a limit anything is
 * compared against.
 */
export async function updateLlmAppLimitsAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const enabled = required(form, "enabled") === "true";

    const dailyRaw = text(form, "dailyCallLimit");
    const dailyCallLimit = dailyRaw === null ? null : Number.parseInt(dailyRaw, 10);
    if (dailyCallLimit !== null && !Number.isInteger(dailyCallLimit)) {
      throw new FormError("daily call limit must be a whole number, or blank for the default.");
    }

    const spendRaw = text(form, "monthlySpendLimitUsd");
    const spendUsd = spendRaw === null ? null : Number.parseFloat(spendRaw);
    if (spendUsd !== null && !Number.isFinite(spendUsd)) {
      throw new FormError("monthly spend limit must be an amount in dollars, or blank for the default.");
    }
    const monthlySpendLimitMicroUsd = spendUsd === null ? null : Math.round(spendUsd * 1_000_000);

    await upsertAppLimits(db, {
      app,
      enabled,
      dailyCallLimit,
      monthlySpendLimitMicroUsd,
      actorIdentityId: admin.identityId,
    });
    revalidateUsage(app);
    return enabled
      ? `${app} is enabled: ${dailyCallLimit ?? "default"} calls/day, ${
          spendUsd === null ? "no spend cap" : `$${spendUsd.toFixed(2)}/30d`
        }.`
      : `${app} is now disabled: the gateway will refuse its calls.`;
  });
}

/**
 * Every MCP control lever the owner has is a directive. Not a direct DB write
 * against another product's tables — admin never RPCs a product — but a
 * desired-state delta the product polls and applies. Missing a directive is
 * not a leak; the next poll re-asserts, same catch-up guarantee as the access
 * feed. Every kind requires `management:owner` — the same bar as changing an
 * app grant, and for the same reason: disabling a tool or a person's key
 * IS changing what they can do.
 */

export async function publishMcpKeyDisableAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const keyRef = required(form, "keyRef");
    const reason = text(form, "reason") ?? undefined;
    const cursor = await publishDirective(db, {
      kind: "key.disable",
      app,
      keyRef,
      reason,
      publishedBy: admin.identityId,
    });
    revalidatePath("/mcp/controls");
    revalidatePath("/mcp/activity");
    return `Paused. ${appDisplayName(app)} refuses this connection's calls within a minute.`;
  });
}

export async function publishMcpKeyEnableAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const keyRef = required(form, "keyRef");
    const cursor = await publishDirective(db, {
      kind: "key.enable",
      app,
      keyRef,
      publishedBy: admin.identityId,
    });
    revalidatePath("/mcp/controls");
    return `Resumed. This connection works in ${appDisplayName(app)} again within a minute.`;
  });
}

export async function publishMcpIdentityDisableAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const identityRef = required(form, "identityRef");
    const reason = text(form, "reason") ?? undefined;
    const cursor = await publishDirective(db, {
      kind: "identity.disable",
      app,
      identityRef,
      reason,
      publishedBy: admin.identityId,
    });
    revalidatePath("/mcp/controls");
    return `Paused. ${appDisplayName(app)} refuses this person's assistant within a minute. They can still use the product themselves.`;
  });
}

export async function publishMcpIdentityEnableAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const identityRef = required(form, "identityRef");
    const cursor = await publishDirective(db, {
      kind: "identity.enable",
      app,
      identityRef,
      publishedBy: admin.identityId,
    });
    revalidatePath("/mcp/controls");
    return `Resumed. This person's assistant works in ${appDisplayName(app)} again within a minute.`;
  });
}

/**
 * What the team learned from one kind of failed assistant call, and where its fix stands (Assistants, Failures). Any
 * person who may open the console may write one: it changes no access, and the log records who did.
 */
export async function saveMcpFailureNoteAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await adminGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tool = required(form, "tool");
    const errorCode = text(form, "errorCode") ?? "";
    const state = required(form, "state");
    if (!isNoteState(state)) throw new FormError("Choose where the fix stands.");
    const note = text(form, "note") ?? "";
    if (note.length > NOTE_MAX) throw new FormError(`Keep the note under ${NOTE_MAX} characters.`);
    await saveFailureNote(db, { app, tool, errorCode, state, note, actorIdentityId: admin.identityId });
    revalidatePath("/mcp/failures");
    revalidatePath("/mcp/activity", "layout");
    return state === "fixed" ? "Marked fixed. If it fails again, it opens again." : "Saved.";
  });
}

export async function publishMcpToolDisableAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tool = required(form, "tool");
    const reason = text(form, "reason") ?? undefined;
    const cursor = await publishDirective(db, {
      kind: "tool.disable",
      app,
      tool,
      reason,
      publishedBy: admin.identityId,
    });
    revalidatePath("/mcp/controls");
    return `Taken offline. ${appDisplayName(app)} refuses ${tool} for everyone within a minute.`;
  });
}

export async function publishMcpToolEnableAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tool = required(form, "tool");
    const cursor = await publishDirective(db, {
      kind: "tool.enable",
      app,
      tool,
      publishedBy: admin.identityId,
    });
    revalidatePath("/mcp/controls");
    return `Back online. Assistants can run ${tool} in ${appDisplayName(app)} again within a minute.`;
  });
}

export async function publishMcpToolLimitAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const tool = required(form, "tool");
    const raw = text(form, "callsPerDay");
    let callsPerDay: number | null = null;
    if (raw !== null) {
      const n = Number.parseInt(raw, 10);
      if (!Number.isInteger(n) || n < 1) {
        throw new FormError("calls per day must be a whole number ≥1, or blank for uncapped.");
      }
      callsPerDay = n;
    }
    const cursor = await publishDirective(db, {
      kind: "app.limit.set",
      app,
      tool,
      callsPerDay,
      publishedBy: admin.identityId,
    });
    revalidatePath("/mcp/controls");
    return callsPerDay === null
      ? `Cap removed. ${tool} in ${appDisplayName(app)} has no daily limit.`
      : `Capped. ${tool} in ${appDisplayName(app)} may run ${callsPerDay} times a day.`;
  });
}

/**
 * Mint a foxden install code.
 *
 * This is what gets handed to someone who should be able to install the CLI
 * but must not be handed a GitHub token — a customer, a pilot, a tester.
 * GitHub cannot grant release assets without granting the repository, so the
 * alternative to this button is giving that person the whole monorepo.
 *
 * Shown exactly once, like an invitation link and for the same reason: only
 * the hash is stored, so a lost code is re-issued rather than looked up.
 */
export async function createInstallCodeAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const orgId = required(form, "orgId");
    const label = text(form, "label");
    const team = text(form, "kind") === "team";
    const minted = await mintRecordedInstallCode(db, { orgId, label, team, actorIdentityId: admin.identityId });
    revalidatePath("/cli-access");
    return `Install code created. Send it now. It is shown once and expires ${minted.expiresAt.toISOString().slice(0, 10)}:\n${minted.code}`;
  });
}

export async function revokeInstallCodeAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const id = required(form, "installCodeId");
    const revoked = await revokeInstallCode(db, id);
    if (!revoked) throw new FormError("that code is already revoked, or does not exist");
    await writeAudit(db, {
      actorIdentityId: admin.identityId,
      action: "install_code.revoked",
      entityType: "cli_install_code",
      entityId: id,
    });
    revalidatePath("/cli-access");
    return "Install code revoked. Any download using it now gets a 401.";
  });
}

function revalidateDirectory(): void {
  revalidatePath("/directory");
  revalidatePath("/people");
  revalidatePath("/access");
  revalidatePath("/");
}

/**
 * "Sync now" and the preview's "Apply" — one action, because both mean the
 * same thing: read the directory as it is now, plan, and apply. A stored
 * preview is never replayed; see `applyDirectorySync`.
 */
export async function syncDirectoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const report = await applyDirectorySync(db, required(form, "connectionId"), admin.identityId);
    revalidateDirectory();
    if (report.error) throw new FormError(`The sync could not run: ${report.error}`);
    const invited = report.invitations.filter((i) => i.status === "invited" || i.status === "linked").length;
    return (
      `Applied ${report.actions.length} change${report.actions.length === 1 ? "" : "s"}` +
      `, ${report.problems.length} row${report.problems.length === 1 ? "" : "s"} left for review` +
      `, ${invited} product invitation${invited === 1 ? "" : "s"} sent. The report below has the detail.`
    );
  });
}

/**
 * Send one product invitation again — for one that lapsed (products expire
 * them) or one the product did not answer. Sends nothing once the person's
 * account there is linked.
 */
export async function resendInvitationAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const outcome = await inviteIntoProduct(db, required(form, "identityId"), app);
    return `${app}: ${describeInvitation(outcome)}`;
  });
}

export async function disconnectDirectoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    await disconnectDirectory(db, required(form, "connectionId"), admin.identityId);
    revalidateDirectory();
    return "Disconnected. People and grants the directory made stay as they are.";
  });
}

export async function addDirectoryRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    // The same app:role pair `AppRoleSelect` posts on the Access page.
    const [pairApp, pairRole] = text(form, "appRolePair")?.split(":") ?? [];
    const app = appIdSchema.parse(text(form, "app") ?? (pairApp || required(form, "app")));
    const role = text(form, "role") ?? (pairRole || required(form, "role"));
    await addRule(db, {
      connectionId: required(form, "connectionId"),
      groupExternalId: required(form, "group"),
      app,
      role,
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/directory");
    return `Rule added: ${app}:${role}. Nothing changes until you preview and apply.`;
  });
}

export async function deleteDirectoryRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const { revoked } = await deleteRule(db, required(form, "ruleId"), admin.identityId);
    revalidateDirectory();
    return revoked > 0
      ? `Rule removed. It was the last rule, so the ${revoked} grant${revoked === 1 ? "" : "s"} it made were revoked.`
      : "Rule removed. The next sync withdraws what only it gave.";
  });
}

export async function createEventSubscriptionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const types = form.getAll("types").filter((t): t is string => typeof t === "string" && t !== "");
    const created = await createSubscription(db, {
      name: required(form, "name"),
      url: required(form, "url"),
      types,
      secret: text(form, "secret") ?? undefined,
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/events");
    return created.generated
      ? `Subscribed. Signing secret (shown once, store it now): ${created.secret}`
      : "Subscribed. Deliveries are signed with the secret you supplied.";
  });
}

export async function deleteEventSubscriptionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const gone = await deleteSubscription(db, required(form, "subscriptionId"), admin.identityId);
    revalidatePath("/events");
    return gone ? "Subscription deleted." : "That subscription is already gone.";
  });
}

export async function setEventSubscriptionEnabledAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const enabled = required(form, "enabled") === "true";
    await setSubscriptionEnabled(db, required(form, "subscriptionId"), enabled, admin.identityId);
    revalidatePath("/events");
    return enabled ? "Subscription resumed." : "Subscription paused. Events are not queued for it meanwhile.";
  });
}
