"use server";

import { isRole, MEMBERSHIP_COPY, type Role } from "@codefox/shared/access";
import {
  AgentAdminError,
  MembershipError,
  revokeInvite,
  setMemberRole,
  setMemberSeesTeam,
} from "@/modules/auth/members";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { eq } from "drizzle-orm";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { markSequencesNoticeRead } from "@/modules/sequences/ended";
import { requireAdmin, requireUser, setSessionCookie } from "@/lib/session";
import { emailTemplates, users } from "@/db/schema";
import { signInDoor, signInDoors } from "@/modules/auth/sign-in-doors";
import { writeAudit } from "@/modules/activities/service";
import { peopleChangeRefusal } from "@/modules/access/people-from-admin";
import {
  createRule,
  deleteRule,
  ruleInputSchema,
  ruleJson,
  setRuleEnabled,
  updateRule,
} from "@/modules/automations/service";
import { createSession, setCloudtalkAgentId, setPassword, setUserDisabled } from "@/modules/auth/service";
import { inviteTeammate } from "@/modules/auth/onboarding";
import { updateBrand } from "@/modules/brands/service";
import { sanitizeTemplateHtml } from "@/modules/messaging/templates";
import { createApiKey, revokeApiKey } from "@/modules/mcp-keys/service";
import { setMyNewLeadAlerts } from "@/modules/notifications/service";
import { getSettings, setSetting } from "@/modules/settings/registry";
import { OPTIONAL_MODULES, type OptionalModule } from "@/config/env";
import {
  StageError,
  addStage,
  archivePipeline,
  archiveStage,
  createPipeline,
  duplicatePipeline,
  getStage,
  moveStage,
  removeStage,
  renamePipeline,
  renameStage,
  setPulseHandoffStage,
  setStageProbability,
  stageSlug,
  updateStage,
} from "@/modules/pipelines/service";

export async function updateBrandAction(formData: FormData): Promise<void> {
  const user = await requireAdmin();
  const id = String(formData.get("brandId"));
  // `updateBrand` writes the audit row itself, with what the name was.
  await db.transaction((tx) =>
    updateBrand(
      tx,
      id,
      {
        name: String(formData.get("name") ?? "") || undefined,
        fromEmail: String(formData.get("fromEmail") ?? "") || null,
        fromName: String(formData.get("fromName") ?? "") || null,
        // Only when the form drew them: a form without the signatory fields must not blank what an MCP call set.
        ...(formData.has("signatoryName")
          ? {
              signatoryName: String(formData.get("signatoryName") ?? "").trim() || null,
              signatoryTitle: String(formData.get("signatoryTitle") ?? "").trim() || null,
              signatoryEmail: String(formData.get("signatoryEmail") ?? "").trim() || null,
            }
          : {}),
      },
      user.id,
    ),
  );
  revalidatePath("/settings");
}

// Signing in makes the account; an invitation decides the role it gets. With PEOPLE_MANAGED_BY=admin every
// one of these refuses.

export async function setUserDisabledAction(
  userId: string,
  disabled: boolean,
): Promise<{ error?: string }> {
  const actor = await requireAdmin();
  const managed = peopleChangeRefusal();
  if (managed) return { error: managed };
  // A self-check would guard the wrong thing: an admin may switch themselves off when another admin exists,
  // but nobody may switch off the last one. `setMemberActive` asks the shared predicate.
  try {
    await setUserDisabled(db, actor.id, userId, disabled);
  } catch (e) {
    if (e instanceof MembershipError) return { error: refusalMessage(e) };
    throw e;
  }
  revalidatePath("/settings/people");
  return {};
}

export async function setUserRoleAction(userId: string, role: Role): Promise<{ error?: string }> {
  const actor = await requireAdmin();
  const managed = peopleChangeRefusal();
  if (managed) return { error: managed };
  if (!isRole(role)) return { error: "Unknown role" };
  try {
    await setMemberRole(db, actor.id, userId, role);
  } catch (e) {
    // Before MembershipError: the agent refusal is one, and its own sentence is the answer.
    if (e instanceof AgentAdminError) return { error: e.message };
    if (e instanceof MembershipError) return { error: refusalMessage(e) };
    throw e;
  }
  revalidatePath("/settings/people");
  return {};
}

/** Let a member see the team's numbers and records, or stop it. Admins only. */
export async function setUserSeesTeamAction(userId: string, on: boolean): Promise<{ error?: string }> {
  const actor = await requireAdmin();
  const managed = peopleChangeRefusal();
  if (managed) return { error: managed };
  try {
    await setMemberSeesTeam(db, actor.id, userId, on === true);
  } catch (e) {
    if (e instanceof MembershipError) return { error: refusalMessage(e) };
    throw e;
  }
  revalidatePath("/settings/people");
  return {};
}

interface InviteMemberState {
  error?: string;
  link?: string;
}

export async function inviteMemberAction(
  _prev: InviteMemberState,
  formData: FormData,
): Promise<InviteMemberState> {
  const actor = await requireAdmin();
  const managed = peopleChangeRefusal();
  if (managed) return { error: managed };
  // Signed in through Admin, the form is not drawn; `inviteTeammate` refuses the direct call too.
  const invited = await inviteTeammate(db, actor.id, {
    email: String(formData.get("email") ?? ""),
    role: String(formData.get("role") ?? "member"),
  });
  if (!invited.ok) return { error: invited.error };
  revalidatePath("/settings/people");
  return { link: invited.link };
}

export async function revokeInviteAction(inviteId: string): Promise<{ error?: string }> {
  const actor = await requireAdmin();
  const managed = peopleChangeRefusal();
  if (managed) return { error: managed };
  await revokeInvite(db, actor.id, inviteId);
  revalidatePath("/settings/people");
  return {};
}

function refusalMessage(e: MembershipError): string {
  return e.reason === "last-admin" ? MEMBERSHIP_COPY.lastAdmin : "Member not found";
}

// Sets a password on the calling user's own account: their session is the whole authorization. There is no
// "set someone else's password" action.

export interface SetPasswordState {
  error?: string;
  ok?: boolean;
}

// `setPassword` enforces the same policy; stated here so the form gets a readable refusal.
const setPasswordSchema = z.object({
  password: z
    .string()
    .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
    .max(MAX_PASSWORD_LENGTH, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`),
});

export async function setPasswordAction(
  _prev: SetPasswordState,
  formData: FormData,
): Promise<SetPasswordState> {
  const user = await requireUser();
  // Connected to Codefox Admin, a password is kept only by somebody who already has one, as the way in while
  // Admin cannot be reached, never started here.
  if (signInDoor(signInDoors()) === "codefox") {
    const [own] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, user.id)).limit(1);
    if (!own?.passwordHash) return { error: "You sign in through Foxden Admin, so Fennec keeps no password of its own for you." };
  }
  const parsed = setPasswordSchema.safeParse({ password: formData.get("password") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid password" };
  }
  // `setPassword` revokes every session, this browser's included, so mint a fresh one in the same
  // transaction and swap the cookie.
  const token = await db.transaction(async (tx) => {
    await setPassword(tx, user.id, parsed.data.password);
    return createSession(tx, user.id);
  });
  await setSessionCookie(token);
  revalidatePath("/settings/account");
  return { ok: true };
}

export interface CloudtalkAgentState {
  error?: string;
  ok?: boolean;
}

/** Only ever the caller's own row: their session is the whole authorization. */
export async function setCloudtalkAgentAction(
  _prev: CloudtalkAgentState,
  formData: FormData,
): Promise<CloudtalkAgentState> {
  const user = await requireUser();
  const saved = await db.transaction((tx) => setCloudtalkAgentId(tx, user.id, String(formData.get("agentId") ?? "")));
  if (!saved.ok) return { error: saved.error };
  revalidatePath("/settings/account");
  return { ok: true };
}

/**
 * The caller's own switches, and for an admin the team's. The team's are read only when the form drew
 * them, so a member's post cannot reach them.
 */
export async function setNewLeadAlertsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction(async (tx) => {
      await setMyNewLeadAlerts(tx, user.id, formData.get("mine") != null);
      // This form keeps the sources; the team's switches are the notification rules.
      if (user.role === "admin" && formData.has("sourcesShown")) {
        await setSetting(tx, "new_lead_alert_sources", formData.getAll("source").map(String), user.id);
      }
    });
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/settings/account");
  return {};
}

export async function addStageAction(formData: FormData): Promise<void> {
  const user = await requireAdmin();
  const pipelineId = String(formData.get("pipelineId"));
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return;
  const slug = stageSlug(name);
  // A punctuation-only name ("?!") slugifies to "", a stage no URL can address.
  if (!slug) return;
  await db.transaction(async (tx) => {
    const id = await addStage(tx, pipelineId, { name, slug, isWon: false, isLost: false });
    await writeAudit(tx, {
      actorUserId: user.id,
      action: "stage.added",
      entityType: "pipeline_stage",
      entityId: id,
      after: { name, slug, pipelineId },
    });
  });
  revalidatePath("/settings/pipelines");
}

/**
 * A blank field is "no weight set", not zero. A won stage is 100 and a lost stage 0 by definition, settled
 * by the service.
 */
export async function setStageProbabilityAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireAdmin();
  const stageId = String(formData.get("stageId"));
  const raw = String(formData.get("probability") ?? "").trim();
  let probability: number | null = null;
  if (raw !== "") {
    if (!/^\d{1,3}$/.test(raw)) {
      return { error: "A stage weight is a whole number from 0 to 100, or blank for unweighted." };
    }
    probability = Number(raw);
  }
  try {
    await db.transaction((tx) => setStageProbability(tx, stageId, probability, user.id));
  } catch (err) {
    return actionError(err, "Could not save that weight.");
  }
  revalidatePath("/settings/pipelines");
  // The weighted pipeline is on both of these.
  revalidatePath("/reports");
  return {};
}

export async function renamePipelineAction(formData: FormData): Promise<void> {
  const user = await requireAdmin();
  const pipelineId = String(formData.get("pipelineId"));
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return;
  await db.transaction((tx) => renamePipeline(tx, pipelineId, name, user.id));
  revalidatePath("/", "layout");
}

/**
 * Each refusal comes back as a sentence: thrown, it would reach the browser as Next's generic production
 * error. The service writes the audit row.
 */
export async function moveStageAction(
  pipelineId: string,
  slug: string,
  direction: "up" | "down",
): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await db.transaction((tx) => moveStage(tx, { pipeline: pipelineId, stageSlug: slug, direction }, user.id));
  } catch (err) {
    return actionError(err, "Could not move that stage.");
  }
  // The board's columns, the stage pickers and the funnel all follow this order.
  revalidatePath("/", "layout");
  return {};
}

/**
 * After `after`, or first for null. A drop that changes where new opportunities start says so in `notice`,
 * since a drag asks nothing first.
 */
export async function moveStageAfterAction(
  pipelineId: string,
  slug: string,
  after: string | null,
): Promise<ActionState> {
  const user = await requireAdmin();
  let first: Awaited<ReturnType<typeof moveStage>>;
  try {
    first = await db.transaction((tx) => moveStage(tx, { pipeline: pipelineId, stageSlug: slug, after }, user.id));
  } catch (err) {
    return actionError(err, "Could not move that stage.");
  }
  revalidatePath("/", "layout");
  return first ? { notice: `New opportunities now start in ${first.name}.` } : {};
}

/**
 * Each part goes through the service that owns it, so the refusals and audit rows are the same as over
 * MCP.
 */
export async function updateStageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  const stageId = String(formData.get("stageId"));
  const field = (key: string) => (formData.has(key) ? String(formData.get(key) ?? "").trim() : undefined);
  const name = field("name");
  const weight = field("probability");
  const days = field("rottingDays");
  const color = field("color");
  const role = field("role");
  if (name === "") return { error: "Give the stage a name." };
  if (weight && !/^\d{1,3}$/.test(weight)) {
    return { error: "A stage weight is a whole number from 0 to 100, or blank for unweighted." };
  }
  if (days && !/^\d{1,3}$/.test(days)) {
    return { error: "Days before stuck is a whole number from 1 to 365, or blank for the default." };
  }
  try {
    await db.transaction(async (tx) => {
      const stage = await getStage(tx, stageId);
      if (!stage) throw new StageError("That stage no longer exists; reload the page.");
      if (name !== undefined && name !== stage.name) {
        await renameStage(tx, stageId, name);
        await writeAudit(tx, {
          actorUserId: user.id,
          action: "stage.renamed",
          entityType: "pipeline_stage",
          entityId: stageId,
          after: { name },
        });
      }
      const probability = weight ? Number(weight) : null;
      if (weight !== undefined && probability !== stage.probability) {
        await setStageProbability(tx, stageId, probability, user.id);
      }
      await updateStage(
        tx,
        stageId,
        {
          color: color === undefined ? undefined : color || null,
          // A stage made won or lost here takes no days, whatever the field it had still holds.
          rottingDays: days === undefined || role === "won" || role === "lost" ? undefined : days ? Number(days) : null,
          role: role === undefined ? undefined : role || null,
        },
        user.id,
      );
    });
  } catch (err) {
    return actionError(err, "Could not save that stage.");
  }
  revalidatePath("/", "layout");
  return {};
}

export async function removeStageAction(pipelineId: string, slug: string): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await db.transaction((tx) => removeStage(tx, { pipeline: pipelineId, stageSlug: slug }, user.id));
  } catch (err) {
    return actionError(err, "Could not remove that stage.");
  }
  revalidatePath("/", "layout");
  return {};
}

/**
 * Its open opportunities move first, each move in its own history, and nothing the move would set off runs
 * (`archiveStage`).
 */
export async function archiveStageAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  const pipelineId = String(formData.get("pipelineId"));
  const slug = String(formData.get("stageSlug"));
  const moveTo = String(formData.get("moveTo") ?? "") || null;
  try {
    await db.transaction((tx) => archiveStage(tx, { pipeline: pipelineId, stageSlug: slug, moveTo }, user.id));
  } catch (err) {
    return actionError(err, "Could not archive that stage.");
  }
  revalidatePath("/", "layout");
  return {};
}

export async function createPipelineAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireAdmin();
  const name = String(formData.get("name") ?? "");
  const brandId = String(formData.get("brandId") ?? "") || null;
  try {
    await db.transaction((tx) => createPipeline(tx, { name, brandId }, user.id));
  } catch (err) {
    return actionError(err, "Could not add that pipeline.");
  }
  revalidatePath("/", "layout");
  return {};
}

export async function duplicatePipelineAction(pipelineId: string, name: string): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await db.transaction((tx) => duplicatePipeline(tx, { pipelineId, name }, user.id));
  } catch (err) {
    return actionError(err, "Could not copy that pipeline.");
  }
  revalidatePath("/", "layout");
  return {};
}

export async function archivePipelineAction(pipelineId: string): Promise<ActionState> {
  const user = await requireAdmin();
  try {
    await db.transaction((tx) => archivePipeline(tx, pipelineId, user.id));
  } catch (err) {
    return actionError(err, "Could not archive that pipeline.");
  }
  revalidatePath("/", "layout");
  return {};
}

export async function setPulseHandoffStageAction(formData: FormData): Promise<void> {
  const user = await requireAdmin();
  const pipelineId = String(formData.get("pipelineId"));
  const stageId = String(formData.get("stageId") ?? "") || null;
  await db.transaction(async (tx) => {
    await setPulseHandoffStage(tx, pipelineId, stageId);
    await writeAudit(tx, {
      actorUserId: user.id,
      action: "pipeline.pulse_handoff_stage_changed",
      entityType: "pipeline",
      entityId: pipelineId,
      after: { stageId },
    });
  });
  revalidatePath("/settings/pipelines");
}

export interface TemplateState {
  error?: string;
  ok?: boolean;
}

export async function updateTemplateAction(
  _prev: TemplateState,
  formData: FormData,
): Promise<TemplateState> {
  const user = await requireUser();
  const id = String(formData.get("templateId"));
  const subject = String(formData.get("subject") ?? "").trim();
  // Sanitize on write: the body is later injected into a live contentEditable, a stored-XSS sink. See
  // sanitizeTemplateHtml.
  const bodyHtml = sanitizeTemplateHtml(String(formData.get("bodyHtml") ?? "").trim());
  if (!subject || !bodyHtml) return { error: "Subject and body are required." };

  await db.transaction(async (tx) => {
    const before = (
      await tx.select().from(emailTemplates).where(eq(emailTemplates.id, id)).limit(1)
    )[0];
    if (!before) return;
    await tx
      .update(emailTemplates)
      .set({
        subject,
        bodyHtml,
        version: before.version + 1,
        isActive: formData.get("isActive") === "on",
        updatedAt: new Date(),
      })
      .where(eq(emailTemplates.id, id));
    await writeAudit(tx, {
      actorUserId: user.id,
      action: "template.updated",
      entityType: "email_template",
      entityId: id,
      before: { subject: before.subject, bodyHtml: before.bodyHtml, version: before.version },
      after: { subject, bodyHtml, version: before.version + 1 },
    });
  });
  revalidatePath("/settings/templates");
  return { ok: true };
}

// Admin-only. The MCP automation tools write through the same service, and `ruleInputSchema` rejects any
// rule the worker (evaluateRules) could not run.

export interface RuleEditState {
  error?: string;
  ok?: boolean;
}

export async function toggleRuleAction(ruleId: string, enabled: boolean): Promise<void> {
  const user = await requireAdmin();
  await db.transaction(async (tx) => {
    await setRuleEnabled(tx, ruleId, enabled);
    await writeAudit(tx, {
      actorUserId: user.id,
      action: enabled ? "rule.enabled" : "rule.disabled",
      entityType: "automation_rule",
      entityId: ruleId,
    });
  });
  revalidatePath("/settings/rules");
}

function parseRuleForm(formData: FormData) {
  const brandId = String(formData.get("brandId") ?? "").trim();
  return ruleInputSchema.safeParse({
    name: String(formData.get("name") ?? ""),
    brandId: brandId || null,
    trigger: String(formData.get("trigger") ?? ""),
    conditions: ruleJson(formData.get("conditions"), "{}", "conditions"),
    actions: ruleJson(formData.get("actions"), "[]", "actions"),
  });
}

export async function createRuleAction(
  _prev: RuleEditState,
  formData: FormData,
): Promise<RuleEditState> {
  const user = await requireAdmin();
  let parsed: ReturnType<typeof parseRuleForm>;
  try {
    parsed = parseRuleForm(formData);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "The rule is not valid JSON." };
  }
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid rule" };
  try {
    await db.transaction(async (tx) => {
      const id = await createRule(tx, parsed.data);
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "rule.created",
        entityType: "automation_rule",
        entityId: id,
        after: parsed.data as never,
      });
    });
  } catch (err) {
    return actionError(err, "The rule was not saved. Try again.");
  }
  revalidatePath("/settings/rules");
  return { ok: true };
}

export async function updateRuleAction(
  _prev: RuleEditState,
  formData: FormData,
): Promise<RuleEditState> {
  const user = await requireAdmin();
  const ruleId = String(formData.get("ruleId"));
  let parsed: ReturnType<typeof parseRuleForm>;
  try {
    parsed = parseRuleForm(formData);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "The rule is not valid JSON." };
  }
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid rule" };
  try {
    await db.transaction(async (tx) => {
      const ok = await updateRule(tx, ruleId, parsed.data);
      if (ok) {
        await writeAudit(tx, {
          actorUserId: user.id,
          action: "rule.updated",
          entityType: "automation_rule",
          entityId: ruleId,
          after: parsed.data as never,
        });
      }
    });
  } catch (err) {
    return actionError(err, "The rule was not saved. Try again.");
  }
  revalidatePath("/settings/rules");
  return { ok: true };
}

export async function deleteRuleAction(formData: FormData): Promise<void> {
  const user = await requireAdmin();
  const ruleId = String(formData.get("ruleId"));
  await db.transaction(async (tx) => {
    const ok = await deleteRule(tx, ruleId);
    if (ok) {
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "rule.deleted",
        entityType: "automation_rule",
        entityId: ruleId,
      });
    }
  });
  revalidatePath("/settings/rules");
}

// Per-user API keys for the browser extension (`fmk_`). The raw key is returned once and never
// recoverable. Everything is scoped to the calling user, so there is no owner check.

export interface McpKeyState {
  token?: string;
  prefix?: string;
  label?: string;
  error?: string;
}

const mcpLabelSchema = z.string().trim().max(60, "Label must be 60 characters or fewer");

export async function createMcpKeyAction(
  _prev: McpKeyState,
  formData: FormData,
): Promise<McpKeyState> {
  const user = await requireUser();
  const parsed = mcpLabelSchema.safeParse(formData.get("label") ?? "");
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid label" };
  }
  const label = parsed.data || "Untitled key";
  const { token, row } = await db.transaction(async (tx) => {
    const created = await createApiKey(tx, user.id, label);
    await writeAudit(tx, {
      actorUserId: user.id,
      action: "mcp_key.created",
      entityType: "mcp_api_key",
      entityId: created.row.id,
    });
    return created;
  });
  revalidatePath("/settings/integrations");
  return { token, prefix: row.prefix, label: row.label };
}

export async function revokeMcpKeyAction(id: string): Promise<void> {
  const user = await requireUser();
  await db.transaction(async (tx) => {
    // Only audit a revocation that happened: a request for a missing, foreign or already-revoked id must not
    // forge an entry.
    const revoked = await revokeApiKey(tx, user.id, id);
    if (revoked) {
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "mcp_key.revoked",
        entityType: "mcp_api_key",
        entityId: id,
      });
    }
  });
  revalidatePath("/settings/integrations");
}

/** Read and written in one transaction, so the list saved is the one this switch changed. */
export async function setModuleSwitchAction(module: OptionalModule, on: boolean): Promise<ActionState> {
  const admin = await requireAdmin();
  if (!OPTIONAL_MODULES.includes(module)) return { error: "That is not an optional module." };
  try {
    await db.transaction(async (tx) => {
      const off = new Set((await getSettings(tx)).disabledModules);
      if (on) off.delete(module);
      else off.add(module);
      await setSetting(tx, "disabled_modules", [...off], admin.id);
    });
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // The sidebar, the settings menu and every module's pages read it.
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Once one manager has read it, the notice leaves every manager's screen. */
export async function readSequencesNoticeAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  await markSequencesNoticeRead(db, admin.id);
  revalidatePath("/", "layout");
  return {};
}
