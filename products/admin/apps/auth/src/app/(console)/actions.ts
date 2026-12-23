"use server";

import { revalidatePath } from "next/cache";
import {
  appIdSchema,
  type AppId,
} from "@codefox/shared/contracts/events.ts";
import { suiteMcpEndpoint } from "@codefox/shared/mcp/connect.ts";
import type { ActionState } from "@codefox/shared/http/action";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { adminGate, ownerGate } from "@/lib/action-guard";
import { isDemoVisitor } from "@/modules/signin/demo-door";
import { readProductRoles } from "@/modules/mirror/product-roles";
import {
  McpKeyRefused,
  createAgentSuiteKey,
  revokeMcpKey,
} from "@/modules/mcp-keys/service";
import { GrantRefused } from "@/modules/grants/service";
import {
  addRule,
  applyDirectorySync,
  checkDirectory,
  deleteRule,
  disconnectDirectory,
  DirectoryRefused,
  type DirectorySyncReport,
} from "@/modules/directory/service";
import {
  PersonAccessPartlySaved,
  ownersTakeProducts,
  savePersonAccess,
} from "@/modules/grants/person-access";
import { appDisplayName } from "@/components/app-mark";
import { NO_ACCESS, levelLabel } from "@/lib/access-words";
import { setScheduleStatus } from "@/modules/suite-schedules/service";
import {
  createSubscription,
  SubscriptionRefused,
  deleteSubscription,
  setSubscriptionEnabled,
} from "@/modules/suite-events/service";
import {
  IdentityRefused,
  createAgentIdentity,
  getIdentity,
  setIdentityStatus,
} from "@/modules/identities/service";
import {
  InvitationRefused,
  listPendingInvitations,
  revokeInvitation,
} from "@/modules/invitations/service";
import { bringPeopleIn, parseAddresses, type BroughtIn } from "@/modules/invitations/bring-in";
import { invitationSenderFor } from "@/modules/invitations/sender";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { productName } from "@/lib/workspace-products";
import { nameWorkspace } from "@/modules/orgs/name-workspace";
import { OrgRefused, setOutsideWaits, setSuiteRunWithoutAsking, updateOrg } from "@/modules/orgs/service";
import { setSignInChoices, SignInChoiceRefused } from "@/modules/signin/doors";
import { BrandRefused, LOGO_MAX_BYTES, saveOrgBrand } from "@/modules/brand/service";
import { askProductAndRecord } from "@/modules/updates/ask";
import { AppLimitsRefused, upsertAppLimits, upsertDeploymentLimits } from "@/modules/llm/limits";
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
import { DAILY_CAP_MAX, setHold, validDailyCap, type RuleKind } from "@/modules/mcp-events/holds";
import {
  createAgentOAuthClient,
  deleteAgentOAuthClient,
} from "@/modules/mcp-oauth/service";

/**
 * Three rules for every action here:
 * 1. **`ownerGate()` first, in the action.** A server action is a public HTTP endpoint: hiding its button
 * protects nothing, and a `management:member` can read every page.
 * 2. **Input is parsed, never cast.** `as string` on `formData.get()` is how `null` reaches the database.
 * 3. **Refusals come back as text, not exceptions**: an error page loses the form.
 */

/**
 * Trim to `null`. An empty input is "not provided", never `""`: several columns are unique, and two empty
 * strings collide where two nulls do not.
 */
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
 * `undefined` is the service's own default (none for a person's key, `AGENT_KEY_TTL_DAYS` for an agent's),
 * `null` is never.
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

function appOrigin(): string {
  return env().APP_ORIGIN.replace(/\/+$/, "");
}

/** Turns the known refusals into a message. Anything else goes through to the error boundary and the logs. */
async function run(fn: () => Promise<string>): Promise<ActionState> {
  try {
    return { ok: true, notice: await fn() };
  } catch (error) {
    if (
      error instanceof GrantRefused ||
      error instanceof OrgRefused ||
      error instanceof DirectoryRefused ||
      error instanceof BrandRefused ||
      error instanceof IdentityRefused ||
      error instanceof InvitationRefused ||
      error instanceof RoutingPolicyRefused ||
      error instanceof EvaluatedModelRefused ||
      error instanceof ProviderKeyRefused ||
      error instanceof AppLimitsRefused ||
      error instanceof McpKeyRefused ||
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
 * Gives every Owner the products the rule has not reached (`ownersBehind`). A person's act, never automatic,
 * because it gives people access.
 */
export async function ownersTakeProductsAction(_prev: ActionState, _form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const behind = await ownersTakeProducts(db, admin.identityId);
    revalidatePath("/people");
    revalidatePath("/");
    if (behind === 0) return "Every Owner already manages every product.";
    return behind === 1 ? "1 Owner can now manage every product." : `${behind} Owners can now manage every product.`;
  });
}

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
 * Writes only what differs from what the person holds, each through the service a single change uses, so the
 * feed, the audit log and every rule hold. Admin's own level goes first: becoming an Owner gives every
 * product, and stepping down is what lets a product's level be lowered.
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

/**
 * Each product's OWN `users.role` for one person. Admin's stored role is advisory, so this is where a
 * difference shows.
 * `null` means unknown, not no role: the product is unreachable or has no linked account yet. Fetched when the
 * record opens, so a slow product never delays the page.
 * `scopes` names the products that follow Admin's role, also for apps held but not linked yet.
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

    const { revokedApps, givenBack, notGivenBack } = await setIdentityStatus(db, identityId, status, admin.identityId, {
      giveBack: form.get("giveBack") === "on",
    });
    revalidatePath("/people");
    revalidatePath(`/people/${identityId}`);
    revalidatePath("/");

    if (status === "suspended") {
      return revokedApps.length
        ? `Suspended. They are signed out, and each product switches them off within a few minutes: ${revokedApps.map(productName).join(", ")}.`
        : "Suspended. They are signed out. They had no access to take away.";
    }
    const back = givenBack.length ? ` They have back what they had: ${givenBack.map(productName).join(", ")}.` : " Their access was not given back: set it on this page.";
    const not = notGivenBack.length ? ` Not given back: ${notGivenBack.map(productName).join(", ")}.` : "";
    return `Reinstated.${back}${not}`;
  });
}

/**
 * A non-human identity answerable to its owner. It never signs in; its credential comes only from {@link
 * createAgentSuiteKeyAction}.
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
 * A provider shows only when it is set up on Connections and switched on here. The service refuses a choice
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

/** Writes the name alone: the domain and who may join are changed on Sign-in. */
export async function nameWorkspaceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    await nameWorkspace(db, { orgId: admin.orgId, company: required(form, "company"), ownName: text(form, "ownName"), actorIdentityId: admin.identityId });
    // Home's first question asks for these with the name; Company's own name field does not send them.
    if (form.has("country")) await saveOrgBrand(db, admin.orgId, { country: text(form, "country"), timeZone: text(form, "timeZone"), actorIdentityId: admin.identityId });
    revalidatePath("/", "layout");
    return "Saved. Your products show this name from now on.";
  });
}

export async function saveWhereAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    await saveOrgBrand(db, admin.orgId, { country: text(form, "country"), timeZone: text(form, "timeZone"), actorIdentityId: admin.identityId });
    revalidatePath("/settings/company");
    return "Saved. Products start with these where nobody has chosen their own.";
  });
}

/** An empty file input keeps the logo there is; the tick box removes it. */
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
      postalAddress: text(form, "postalAddress"),
      ...(logo ? { logo: new Uint8Array(await logo.arrayBuffer()) } : {}),
      removeLogo: form.get("removeLogo") === "on",
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/settings/company");
    return "Brand saved. Connected products pick it up within a minute.";
  });
}

/** Per organisation: may the gateway confirm destructive, sending and paid calls for its people. */
export async function setSuiteRunWithoutAskingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const value = form.get("runWithoutAsking") === "on";
    await setSuiteRunWithoutAsking(db, { orgId: required(form, "orgId"), value, actorIdentityId: admin.identityId });
    revalidatePath("/assistants");
    return value
      ? "On. Assistants connected through Foxden now run every tool without asking, scheduled tasks included."
      : "Off. Assistants now ask the person before anything that deletes, sends or costs money; scheduled tasks that would need that are refused.";
  });
}

export async function setOutsideWaitsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const value = form.get("outsideWaits") === "on";
    await setOutsideWaits(db, { orgId: required(form, "orgId"), value, actorIdentityId: admin.identityId });
    revalidatePath("/assistants");
    return value ? "On. What assistants send outside the company now waits for a person." : "Off. Assistants now send outside the company at once, with nobody asked.";
  });
}

export type InvitePeopleState = ActionState<{ people?: BroughtIn[] }>;

function levelsAsked(form: FormData): Array<{ app: AppId; role: string }> {
  const asked: Array<{ app: AppId; role: string }> = [];
  for (const [key, value] of form.entries()) {
    if (!key.startsWith("level:") || typeof value !== "string" || value.trim() === "") continue;
    const app = appIdSchema.safeParse(key.slice("level:".length));
    if (!app.success) throw new FormError("That is not a product on this server.");
    asked.push({ app: app.data, role: value.trim() });
  }
  return asked;
}

function invitedSummary(people: readonly BroughtIn[]): string {
  const count = (test: (person: BroughtIn) => boolean) => people.filter(test).length;
  const said = (n: number, one: string, many: string) => (n === 0 ? null : n === 1 ? one : many.replace("%", String(n)));
  const mailed = count((person) => person.mail === "sent");
  const links = count((person) => person.url !== undefined);
  return [
    said(count((person) => person.result === "invited"), "1 person invited.", "% people invited."),
    said(count((person) => person.result === "given"), "1 person who was already here was given access.", "% people who were already here were given access."),
    said(mailed, "1 email sent.", "% emails sent."),
    links > 0 && people.some((person) => person.mail === "no_sender") ? MAIL_OFF_COPY : null,
    said(count((person) => person.mail === "failed"), "1 email could not be sent.", "% emails could not be sent."),
    said(links, "Copy their link below and send it yourself. It is shown once.", "Copy each link below and send it yourself. They are shown once."),
    said(count((person) => person.result === "unchanged"), "1 person needed nothing.", "% people needed nothing."),
    said(count((person) => person.result === "refused"), "1 person was left out, for the reason beside them.", "% people were left out, for the reason beside each."),
  ].filter(Boolean).join(" ");
}

/**
 * **Mail leaves only when the form says `send=email`**, which only "Invite and email" posts. Anything else
 * (the submit chord, a form posted by hand) makes links and sends nothing.
 */
export async function invitePeopleAction(_prev: InvitePeopleState, form: FormData): Promise<InvitePeopleState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  try {
    const { people, unreadable } = parseAddresses(required(form, "addresses"));
    // A typo is fixed before anybody is invited: half a pasted list going out is harder to put right than none.
    if (unreadable.length > 0) throw new FormError(`Not an email address: ${unreadable.join(", ")}. Fix or remove it, then invite again.`);
    const send = form.get("send") === "email";
    const brought = await bringPeopleIn(
      db,
      { people, orgId: required(form, "orgId"), apps: levelsAsked(form), actorIdentityId: admin.identityId, send },
      send ? await invitationSenderFor(db, admin) : null,
      productName,
    );
    revalidatePath("/people");
    return { ok: true, notice: invitedSummary(brought), people: brought };
  } catch (error) {
    if (error instanceof InvitationRefused || error instanceof GrantRefused || error instanceof FormError) return { error: error.message };
    throw error;
  }
}

/** The link they had stops working; the levels are the ones the invitation carries. */
export async function emailInvitationAgainAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const id = required(form, "invitationId");
    const invitation = (await listPendingInvitations(db)).find((row) => row.id === id);
    if (!invitation) throw new FormError("That invitation is no longer open.");
    const apps = invitation.apps.map((entry) => ({ app: appIdSchema.parse(entry.app), role: entry.role }));
    // Asked before anything is replaced: with no sender the link they hold must keep working.
    const sender = await invitationSenderFor(db, admin);
    if (!sender) throw new FormError(`${MAIL_OFF_COPY} Invite ${invitation.email} again to get a link to copy.`);
    const [person] = await bringPeopleIn(
      db,
      { people: [{ email: invitation.email, name: invitation.name }], orgId: invitation.orgId, apps, actorIdentityId: admin.identityId, send: true },
      sender,
      productName,
    );
    revalidatePath("/people");
    if (person?.mail === "sent") return `A new link was emailed to ${invitation.email}. The earlier link no longer works.`;
    if (person?.result === "invited") {
      throw new FormError(`The email could not be sent, and the earlier link no longer works. Invite ${invitation.email} again to get a link to copy.`);
    }
    throw new FormError(person?.note ?? "Nothing was sent.");
  });
}

/**
 * A product left blank stays as each person has it. Each person is saved on their own, so one refusal does not
 * stop the others. Admin's own level is never changed here.
 */
export async function savePeopleAccessAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const ids = [...new Set(form.getAll("identityId").filter((value): value is string => typeof value === "string" && value !== ""))];
    if (ids.length === 0) throw new FormError("Choose at least one person.");
    if (ids.length > 100) throw new FormError("Change up to 100 people at a time.");
    const levels = levelsAsked(form).map(({ app, role }): [AppId, string] => [app, role === "none" ? "" : role]);
    if (levels.length === 0) throw new FormError("Choose a level for at least one product.");
    if (levels.some(([app]) => app === "management")) throw new FormError("A level for Admin is changed on the person's own record.");
    let saved = 0;
    let unchanged = 0;
    const refused: string[] = [];
    try {
      for (const identityId of ids) {
        const person = await getIdentity(db, identityId);
        const who = person?.name || person?.email || identityId;
        try {
          const done = await savePersonAccess(db, { identityId, levels, actorIdentityId: admin.identityId });
          if (done.length > 0) saved += 1;
          else unchanged += 1;
        } catch (error) {
          if (error instanceof PersonAccessPartlySaved) {
            saved += 1;
            refused.push(`${who}: partly saved. ${error.message}`);
          } else if (error instanceof GrantRefused) refused.push(`${who}: ${error.message}`);
          else throw error;
        }
      }
    } finally {
      revalidatePath("/people");
      revalidatePath("/");
    }
    const said = [
      saved > 0 ? (saved === 1 ? "Saved for 1 person." : `Saved for ${saved} people.`) : null,
      unchanged > 0 ? (unchanged === 1 ? "1 person already had this." : `${unchanged} people already had this.`) : null,
      refused.length > 0 ? `Not saved:\n${refused.join("\n")}` : null,
    ].filter(Boolean).join(" ");
    if (saved === 0 && refused.length > 0) throw new FormError(said);
    return said;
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
    revalidatePath("/people");
    return "Invitation withdrawn. The link no longer works.";
  });
}

/**
 * The one key minted on somebody else's behalf, because an agent cannot sign in. The service refuses for a
 * person.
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
    const onlyApps = form.getAll("onlyApps").map(String) as AppId[];
    const { token, row } = await createAgentSuiteKey(db, {
      identityId,
      label: required(form, "label"),
      actorIdentityId: admin.identityId,
      expiresAt: expiryChoice(form),
      limits: {
        onlyApps: onlyApps.length ? onlyApps : null,
        readOnly: form.get("readOnly") !== null,
        sendsAlone: form.get("sendsAlone") !== null,
      },
    });
    revalidatePath(`/people/${identityId}`);
    revalidatePath("/connections");
    return (
      `Key "${row.label}" created for the agent${row.expiresAt ? ` (expires ${row.expiresAt.toISOString().slice(0, 10)})` : " (no expiry)"}. Copy it now, it is shown once and only its hash is stored:\n${token}\n\n` +
      `The agent's MCP client calls ${suiteMcpEndpoint(appOrigin())} with the header "Authorization: Bearer <key>". ` +
      `A program calls ${appOrigin()}/api/v1/<app>/<operation> with the same header.`
    );
  });
}

/**
 * A `client_credentials` client: the agent exchanges the secret for short-lived tokens, so no long-lived key
 * sits on its box. The service refuses for a person. The secret is shown once.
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
      // An owner may revoke anyone's key, a member only their own. The demo's visitor is an Owner by the seed and is
      // scoped like a member.
      ownerIdentityId: admin.role === "owner" && !isDemoVisitor(admin) ? undefined : admin.identityId,
    });
    if (!revoked) throw new FormError("no live key with that id.");
    revalidatePath("/connections");
    revalidatePath("/people", "layout");
    return "Key revoked. A client presenting it is refused on its next call.";
  });
}

/**
 * Your own always; anyone's if you are an owner. Resume is not here on purpose: a resumed job acts as its
 * creator again, so only they resume it.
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
    revalidatePath("/assistants");
    return action === "cancel"
      ? "Cancelled. It will not run again."
      : "Paused. It does not run until its owner resumes it.";
  });
}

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
    if (tierRaw !== "fast" && tierRaw !== "best" && tierRaw !== "realtime") {
      throw new FormError("tier must be fast, best or realtime.");
    }
    const model = required(form, "model");
    const maxOutputTokens = Number.parseInt(required(form, "maxOutputTokens"), 10);

    // Where answers reach a product's customers unreviewed, a model nobody marked evaluated saves only with the
    // explicit "Route anyway".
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
    if (tierRaw !== "fast" && tierRaw !== "best" && tierRaw !== "realtime" && !isAudioTier(tierRaw)) {
      throw new FormError("tier must be fast, best, realtime, transcribe or speak.");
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

/** The notice names the vendor and how it was placed, never the key, and nothing here logs the form. */
export async function saveLlmProviderKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const key = required(form, "key");
    const chosen = text(form, "provider");
    // The vendor is asked before anything is saved: a key it refuses is not stored, and one it could not be asked
    // about is stored and said to be unchecked.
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

/** Its env key, if set, answers from the next call. */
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
 * A blank ceiling clears it, otherwise nobody could remove one; the default then applies, so nothing is
 * uncapped.
 * Dollars in, integer micro-USD stored. `Math.round` because `19.99 * 1_000_000` is not an integer and the
 * column is a `bigint`.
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
 * Blank means the default. Dollars in, integer micro-USD stored. A value above the plan's is refused by
 * `upsertDeploymentLimits`.
 */
export async function updateLlmDeploymentLimitsAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const dailyRaw = text(form, "personDailyCallLimit");
    const personDailyCallLimit = dailyRaw === null ? null : Number.parseInt(dailyRaw, 10);
    if (personDailyCallLimit !== null && !Number.isInteger(personDailyCallLimit)) {
      throw new FormError("a person's calls per day must be a whole number, or blank for the default.");
    }
    const dollars = (name: string): number | null => {
      const raw = text(form, name);
      if (raw === null) return null;
      const usd = Number.parseFloat(raw);
      if (!Number.isFinite(usd)) throw new FormError("a spend limit must be an amount in dollars, or blank for the default.");
      return Math.round(usd * 1_000_000);
    };
    await upsertDeploymentLimits(db, {
      personDailyCallLimit,
      personMonthlySpendLimitMicroUsd: dollars("personMonthlySpendLimitUsd"),
      totalMonthlySpendLimitMicroUsd: dollars("totalMonthlySpendLimitUsd"),
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/usage");
    return "Limits for people and the whole server saved.";
  });
}

const HOLD_KINDS: readonly RuleKind[] = ["connection", "person", "tool", "cap"];

/**
 * Publishes a directive the app applies itself; Admin never writes to a product. An Owner's act, because it
 * changes what a person can do.
 */
export async function setAssistantHoldAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const app = appIdSchema.parse(required(form, "app"));
    const kind = HOLD_KINDS.find((known) => known === required(form, "kind"));
    if (!kind) throw new FormError("kind must be connection, person, tool or cap.");
    const held = required(form, "held") === "true";
    const callsPerDay = held && kind === "cap" ? Number(required(form, "callsPerDay")) : undefined;
    if (held && kind === "cap" && !validDailyCap(callsPerDay)) throw new FormError(`The limit must be a whole number from 1 to ${DAILY_CAP_MAX.toLocaleString("en-GB")}.`);
    await setHold(db, { kind, app, target: required(form, "target"), held, callsPerDay, actorIdentityId: admin.identityId });
    revalidatePath("/assistants");
    if (callsPerDay !== undefined) return "Limited within a minute. It is listed under Held back until you remove it.";
    return held ? "Held back within a minute. It is listed at the top of this page until you undo it." : "Given back. It works again within a minute.";
  });
}

export async function deleteEventSubscriptionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const gone = await deleteSubscription(db, required(form, "subscriptionId"), admin.identityId);
    revalidatePath("/assistants");
    return gone ? "Removed. Nothing more is sent to it." : "It is already gone.";
  });
}

/** The notice is the signing secret, answered once and never again. */
export async function createEventSubscriptionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const { secret } = await createSubscription(db, {
      name: required(form, "name"),
      url: required(form, "url"),
      types: form.getAll("types").filter((type): type is string => typeof type === "string" && type !== ""),
      actorIdentityId: admin.identityId,
    });
    revalidatePath("/assistants");
    return secret;
  });
}

export async function setEventSubscriptionEnabledAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const enabled = required(form, "enabled") === "true";
    await setSubscriptionEnabled(db, required(form, "subscriptionId"), enabled, admin.identityId);
    revalidatePath("/assistants");
    return enabled ? "Resumed." : "Paused. What happens meanwhile is not sent later.";
  });
}

function checked(report: DirectorySyncReport): string {
  if (report.error) return `The directory could not be read: ${report.error}`;
  const n = report.actions.length;
  return n === 0 ? "Checked. Nothing would change." : `Checked. ${n} change${n === 1 ? "" : "s"} to look at. Nothing is applied yet.`;
}

export async function checkDirectoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  return run(async () => {
    const report = await checkDirectory(db, required(form, "connectionId"));
    revalidatePath("/people");
    if (report.error) throw new FormError(checked(report));
    return checked(report);
  });
}

/** The plan is named by the form; `applyDirectorySync` refuses to apply any other. */
export async function applyDirectoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const report = await applyDirectorySync(db, required(form, "connectionId"), required(form, "plan"), admin.identityId);
    revalidatePath("/people");
    revalidatePath("/");
    if (report.error) throw new FormError(`The directory could not be read, so nothing was applied: ${report.error}`);
    if (!report.applied) throw new FormError("The directory changed since this was shown. Nothing was applied: look at the new list first.");
    return `Applied ${report.actions.length} change${report.actions.length === 1 ? "" : "s"}.`;
  });
}

export async function disconnectDirectoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    await disconnectDirectory(db, required(form, "connectionId"), admin.identityId);
    revalidatePath("/people");
    return "Disconnected. People and access it gave stay as they are.";
  });
}

export async function addDirectoryRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const connectionId = required(form, "connectionId");
    const [app, role] = required(form, "level").split(":");
    await addRule(db, {
      connectionId,
      groupExternalId: required(form, "group"),
      app: appIdSchema.parse(app),
      role: role ?? "",
      actorIdentityId: admin.identityId,
    });
    const report = await checkDirectory(db, connectionId);
    revalidatePath("/people");
    return `Rule added. ${checked(report)}`;
  });
}

export async function deleteDirectoryRuleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const gate = await ownerGate();
  if (!gate.ok) return gate.refusal;
  const admin = gate.admin;
  return run(async () => {
    const { revoked } = await deleteRule(db, required(form, "ruleId"), admin.identityId);
    const report = await checkDirectory(db, required(form, "connectionId"));
    revalidatePath("/people");
    revalidatePath("/");
    const gone = revoked > 0 ? `Rule removed, and access taken away in ${revoked} place${revoked === 1 ? "" : "s"}.` : "Rule removed.";
    return `${gone} ${checked(report)}`;
  });
}
