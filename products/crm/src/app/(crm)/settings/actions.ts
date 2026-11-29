"use server";

import { isRole, MEMBERSHIP_COPY, type Role } from "@codefox/shared/access";
import {
  inviteMember,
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
import { setSetting } from "@/modules/settings/registry";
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
  // The audit row moved into `updateBrand` itself, so the MCP tool that now
  // writes this gets the same one — and so it can record what the name WAS,
  // which this caller never had in front of it.
  await db.transaction((tx) =>
    updateBrand(
      tx,
      id,
      {
        name: String(formData.get("name") ?? "") || undefined,
        fromEmail: String(formData.get("fromEmail") ?? "") || null,
        fromName: String(formData.get("fromName") ?? "") || null,
        // Only when the form drew them: the signatory fields appear with the
        // paper feature, and a form without them must not blank what an MCP
        // call set.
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

// ── Team ─────────────────────────────────────────────────────────────
//
// Anyone with an allowed Workspace account still provisions themselves by
// signing in — the invitation below does not create the account, it decides
// the ROLE that account gets, which is the half that had no answer: every
// self-provisioned colleague landed as a member, forever.
//
// With PEOPLE_MANAGED_BY=admin every one of these refuses: Codefox Admin
// invites, sets roles and removes access, and the page draws none of them.

export async function setUserDisabledAction(
  userId: string,
  disabled: boolean,
): Promise<{ error?: string }> {
  const actor = await requireAdmin();
  const managed = peopleChangeRefusal();
  if (managed) return { error: managed };
  // The self-check used to be the ONLY guard, and it guards the wrong thing:
  // an admin can safely switch themselves off when a colleague admin exists,
  // and cannot safely switch off the last one even if it is somebody else.
  // `setMemberActive` asks the shared predicate, which knows the difference.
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

/** Settings > People's ⋯: let a member see the team's numbers and records, or stop it (PLAT-07). Admins only. */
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
  /** Where to send them. Fennec sends no account mail — see below. */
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

/** One sentence per refusal, and the last-admin one is the suite's. */
function refusalMessage(e: MembershipError): string {
  return e.reason === "last-admin" ? MEMBERSHIP_COPY.lastAdmin : "Member not found";
}

// ── Own account ──────────────────────────────────────────────────────
//
// Sets (or replaces) a password on the *calling* user's own account, so
// their existing Fennec session — proof of who they are — is the whole
// authorization. There is no "set someone else's password" action.

export interface SetPasswordState {
  error?: string;
  ok?: boolean;
}

// The suite's password policy (`assertPasswordPolicy`, which `setPassword`
// also enforces), stated here so the form gets a readable refusal.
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
  // Connected to Codefox Admin, a person signs in there: a password is kept only by somebody who already has one,
  // as the way in while Admin cannot be reached, never started here.
  if (signInDoor(signInDoors()) === "codefox") {
    const [own] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, user.id)).limit(1);
    if (!own?.passwordHash) return { error: "You sign in through Foxden Admin, so Fennec keeps no password of its own for you." };
  }
  const parsed = setPasswordSchema.safeParse({ password: formData.get("password") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid password" };
  }
  // `setPassword` revokes every session for the account, this browser's
  // included — which is the point of it, and which would otherwise log the
  // person out of the page they are standing on while the form said "Saved".
  // So mint a fresh one in the same transaction and swap the cookie: every
  // OTHER session is gone, and the caller keeps the one they are using.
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

/** Save (or clear) the caller's own CloudTalk agent id for click-to-call. Their
 * session is the whole authorization — this only ever touches their own row. */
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
 * The new-lead alerts' switches (Anselm): the caller's own, and for an
 * admin the team's (`new_lead_alerts`, as set_setting writes it), the sources
 * it alerts for and who hears of a partnership lead (Corwin). The team's
 * are read only when the form drew them, so a member's post cannot reach them.
 */
export async function setNewLeadAlertsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction(async (tx) => {
      await setMyNewLeadAlerts(tx, user.id, formData.get("mine") != null);
      // The team's switches are the notification rules, edited on their bells; this form keeps the sources.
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
  // A punctuation-only name ("?!") slugifies to "", which would persist a stage
  // no URL can address. Same shape as the empty-name guard above.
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
 * The weight a stage carries in the weighted pipeline.
 *
 * `ActionState`, not `void`, because this one has refusals a person can reach by
 * typing: a number outside 0-100, and the two the service settles rather than
 * argues about — a won stage is 100 and a lost stage is 0 by definition. A
 * blank field is not zero, it is "no weight set", which is what every stage a
 * client adds through this page has been since the column shipped.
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
  revalidatePath("/dashboard");
  return {};
}

export async function renamePipelineAction(formData: FormData): Promise<void> {
  const user = await requireAdmin();
  const pipelineId = String(formData.get("pipelineId"));
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return;
  await db.transaction((tx) => renamePipeline(tx, pipelineId, name, user.id));
  // The name is on every deal's breadcrumb and in both pickers.
  revalidatePath("/", "layout");
}

/**
 * Bound to an open stage by its row's ⋯ menu, so each refusal ("already the
 * first stage", "only a stage that has never been used can be removed") comes
 * back as the sentence the menu's toast shows: thrown, it would reach the
 * browser as Next's generic production error. The service writes the audit row.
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
 * A drag on Settings → Pipelines (Corwin): the stage now goes after
 * `after`, or first for null. A drop that changes where new opportunities
 * start says so in `notice`, since a drag asks nothing first.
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
 * The stage's edit popup (Corwin): its name, weight, colour and days
 * before stuck in one save. Each part goes through the service that owns it,
 * so the refusals and audit rows are the ones the single forms and MCP get.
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
  // The name, colour and stuck days are on the board, the pickers and the reports.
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
 * Archive a used stage (Corwin): its open opportunities move to the
 * stage picked in the dialog first, each move in its own history, and nothing
 * the move would set off runs (`archiveStage`).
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

/** Bound to a pipeline by its ⋯ menu: the copy is named after it, to rename. */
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
  // Sanitize on write — the body is later injected into a live contentEditable
  // (stored-XSS sink). See sanitizeTemplateHtml.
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

// ── Automation rules ─────────────────────────────────────────────────
//
// Full CRUD over `automation_rules`, admin-only. Every action routes
// through @/modules/automations/service so the UI and the MCP automation
// tools write rules the same validated way. `ruleInputSchema` rejects any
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

// ── API keys ─────────────────────────────────────────────────────────
//
// Per-user API keys for the Fennec browser extension (`fmk_`; the MCP server
// stopped accepting them). The raw key is returned
// once and never recoverable, so create hands it straight back to the client
// for a single display. Everything is scoped to the calling user (their
// Fennec session is the whole authorization) — no owner check.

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
  revalidatePath("/settings/mcp");
  return { token, prefix: row.prefix, label: row.label };
}

export async function revokeMcpKeyAction(id: string): Promise<void> {
  const user = await requireUser();
  await db.transaction(async (tx) => {
    // Only audit a revocation that actually happened — a request for a missing,
    // foreign, or already-revoked id revokes nothing and must not forge an entry.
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
  revalidatePath("/settings/mcp");
}
