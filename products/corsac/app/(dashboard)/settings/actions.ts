"use server";

import { AgentAdminError, LastAdminError, ORGANIZATION_COPY, ROLE_COPY } from "@codefox/shared/access";
import type { ActionState } from "@codefox/shared/http/action";
import { revalidatePath } from "next/cache";
import { AgentKeyError, createAgentApiKey, createApiKey, revokeApiKey } from "@/lib/api/keys";
import { peopleChangeRefusalText } from "@/lib/access/people-from-admin";
import { revokeInvite } from "@/lib/auth/invite";
import { inviteUser } from "@/lib/auth/invite-user";
import { requireAdminActionUser } from "@/lib/auth/require-page-user";
import { isRole, setUserActive, setUserRole, UserNotFoundError } from "@/lib/auth/roles";
import { saveBranding } from "@/lib/branding";
import { LOGO_MAX_BYTES } from "@/lib/branding/image";
import { mailIsOff } from "@/lib/config/env";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { db } from "@/lib/db/client";
import { isLibraryRoomDelivery } from "@/lib/library/room-delivery";
import { isLibraryFilingFrom } from "@/lib/library/filing-from";
import { setLibraryFiling, setLibraryRoomDelivery } from "@/lib/library/setting";
import { importSealCertificateP12, InvalidP12Error } from "@/lib/seal/certs";
import { InvalidSettingsError, updateInstanceSettings } from "@/lib/settings";
import { setDefaultSharing, setEmbedOrigins } from "@/lib/settings-changes";
import {
  createWebhook,
  deleteWebhook,
  getWebhook,
  rotateWebhookSecret,
  setWebhookEnabled,
  SsrfError,
  WEBHOOK_EVENTS,
} from "@/lib/webhooks/service";
import { webhookUrlRefusal } from "@/lib/webhooks/labels";
import { offOnPlayground, playgroundOn } from "@/lib/playground";

/**
 * Every action re-checks admin itself: a server action is an endpoint, and neither the (dashboard) layout nor
 * the page guard runs before a POST reaches it.
 */

/** The plaintext secret is in this response only: the database holds a digest or a ciphertext. */
type SecretFormState = ActionState<{ secret?: string }>;

const WEBHOOK_GONE = "That webhook no longer exists.";

function numberField(formData: FormData, name: string, label: string): number {
  const raw = String(formData.get(name) ?? "").trim();
  const value = Number(raw);
  if (raw === "" || !Number.isFinite(value)) {
    throw new InvalidSettingsError(`${label} must be a number`);
  }
  return value;
}

export async function updateInstanceSettingsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdminActionUser();
  // Refused before anything is written, recorded in admin_events when it changes, and left as it is by a post
  // that does not carry the field.
  const libraryRoomDelivery = formData.get("libraryRoomDelivery");
  if (libraryRoomDelivery !== null && !isLibraryRoomDelivery(libraryRoomDelivery))
    return { error: "Choose who signed documents in Vulpes rooms go to" };
  try {
    await db.transaction(async (tx) => {
      await updateInstanceSettings(tx, {
        tsaUrls: String(formData.get("tsaUrls") ?? "")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
        reminderCadenceDays: numberField(formData, "reminderCadenceDays", "Reminder cadence"),
        reminderCap: numberField(formData, "reminderCap", "Reminder cap"),
      });
      // The ladder's values only, and private on the playground (lib/settings-changes.ts), whose form has no such field.
      const defaultSharing = formData.get("defaultSharing");
      if (defaultSharing !== null) await setDefaultSharing(tx, String(defaultSharing));
      if (libraryRoomDelivery !== null) await setLibraryRoomDelivery(tx, admin.id, libraryRoomDelivery);
      // Only a post from the form that draws the box changes it. "none" keeps which documents it took, for next
      // time.
      if (formData.get("libraryFilingShown") !== null) {
        const choice = formData.get("libraryFiling");
        if (isLibraryFilingFrom(choice)) await setLibraryFiling(tx, admin.id, ["signed"], choice);
        else await setLibraryFiling(tx, admin.id, []);
      }
    });
  } catch (e) {
    if (e instanceof InvalidSettingsError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings");
  return { notice: "Signing settings saved." };
}

/**
 * `updateInstanceSettings` refuses the whole save on a wildcard or anything but a bare origin, so a typo
 * cannot widen who may frame the signing page.
 */
export async function setEmbedOriginsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAdminActionUser();
  const entries = String(formData.get("origins") ?? "")
    .split(/[\s,]+/)
    .filter(Boolean);
  try {
    await setEmbedOrigins(db, entries);
  } catch (e) {
    if (e instanceof InvalidSettingsError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings/api-keys");
  return { notice: ORGANIZATION_COPY.saved };
}

export async function importSealCertificateAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAdminActionUser();
  const file = formData.get("p12");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a .p12 file" };
  try {
    // The passphrase is never logged, echoed back or stored.
    await importSealCertificateP12(
      db,
      Buffer.from(await file.arrayBuffer()),
      String(formData.get("passphrase") ?? ""),
    );
  } catch (e) {
    if (e instanceof InvalidP12Error) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings");
  return {
    notice: "Seal certificate installed. New seals use it; documents already sealed still verify against the retired certificate.",
  };
}

/**
 * The invite row and its email are one transaction. The raw token exists only in the URL inside the enqueued
 * message: it is never logged or returned here.
 * The address is trimmed but never re-cased, because it becomes the login identity. The duplicate check is
 * case-insensitive.
 */
export async function inviteUserAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdminActionUser();
  const invited = await inviteUser(db, admin, String(formData.get("email") ?? ""), String(formData.get("role") ?? "member"));
  if (!invited.ok) return { error: invited.error };
  const { email, role, url } = invited;
  revalidatePath("/settings/people");
  // No mail service: hand over the link (shown once, here), never say "Invitation sent".
  if (mailIsOff()) {
    return { notice: `Invitation created for ${email} (${ROLE_COPY[role].label}). ${MAIL_OFF_COPY} Send them this link yourself: ${url}` };
  }
  // Names the recipient and the role, so the admin sees they picked right. Not the shared
  // `MEMBERSHIP_COPY.inviteSent`, which is for a product that sends no mail.
  return { notice: `Invitation sent to ${email} (${ROLE_COPY[role].label}).` };
}

export async function revokeInviteAction(inviteId: string): Promise<{ error?: string }> {
  await requireAdminActionUser();
  const managed = peopleChangeRefusalText();
  if (managed) return { error: managed };
  await revokeInvite(db, inviteId);
  revalidatePath("/settings/people");
  return {};
}

/** The last-admin guard lives in `setUserRole` (transactional), not here. */
export async function setUserRoleAction(userId: string, role: string): Promise<ActionState> {
  await requireAdminActionUser();
  const managed = peopleChangeRefusalText();
  if (managed) return { error: managed };
  if (!isRole(role)) return { error: "Unknown role" };
  try {
    await setUserRole(db, userId, role);
  } catch (e) {
    if (e instanceof LastAdminError || e instanceof UserNotFoundError || e instanceof AgentAdminError)
      return { error: e.message };
    throw e;
  }
  revalidatePath("/settings/people");
  return { ok: true };
}

/** The last-admin guard and the session teardown both live in `setUserActive` (transactional), not here. */
export async function setUserActiveAction(
  userId: string,
  active: boolean,
): Promise<ActionState> {
  await requireAdminActionUser();
  const managed = peopleChangeRefusalText();
  if (managed) return { error: managed };
  try {
    await setUserActive(db, userId, active);
  } catch (e) {
    if (e instanceof LastAdminError || e instanceof UserNotFoundError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings/people");
  return { ok: true };
}

function keyExpiry(formData: FormData): Date | null {
  const days = Number(formData.get("expiresInDays"));
  return Number.isFinite(days) && days > 0 ? new Date(Date.now() + days * 24 * 60 * 60 * 1000) : null;
}

export async function createApiKeyAction(
  _prev: SecretFormState,
  formData: FormData,
): Promise<SecretFormState> {
  const admin = await requireAdminActionUser();
  const label = String(formData.get("label") ?? "").trim();
  if (!label) return { error: "Give the key a label" };
  const scope = formData.get("scope") === "read" ? "read" : "full";
  const { key } = await createApiKey(db, { label, createdBy: admin.id, scope, expiresAt: keyExpiry(formData) });
  revalidatePath("/settings/api-keys");
  return { secret: key };
}

/**
 * The key acts as the agent; this admin is the actor on its `admin_events` row. `createAgentApiKey` refuses a
 * person, so a person's key stays one only they have seen.
 */
export async function createAgentKeyAction(
  _prev: SecretFormState,
  formData: FormData,
): Promise<SecretFormState> {
  const admin = await requireAdminActionUser();
  const agentId = String(formData.get("agentId") ?? "");
  const label = String(formData.get("label") ?? "").trim();
  if (!label) return { error: "Give the key a label" };
  const scope = formData.get("scope") === "read" ? "read" : "full";
  try {
    const { key } = await createAgentApiKey(db, { actorUserId: admin.id, agentId, label, scope, expiresAt: keyExpiry(formData) });
    revalidatePath("/settings/api-keys");
    return { secret: key };
  } catch (e) {
    if (e instanceof AgentKeyError) return { error: e.message };
    throw e;
  }
}

/** Revoke (a revokedAt stamp) — the key stops authenticating on the next request. */
export async function revokeApiKeyAction(id: string): Promise<ActionState> {
  await requireAdminActionUser();
  await revokeApiKey(db, id);
  revalidatePath("/settings/api-keys");
  return { ok: true };
}

export async function createWebhookAction(
  _prev: SecretFormState,
  formData: FormData,
): Promise<SecretFormState> {
  const admin = await requireAdminActionUser();
  if (playgroundOn()) return { error: offOnPlayground("Webhooks") };
  const url = String(formData.get("url") ?? "").trim();
  const known = new Set<string>(WEBHOOK_EVENTS);
  const events = formData.getAll("events").map(String).filter((e) => known.has(e));
  if (!url) return { error: "Enter the endpoint URL" };
  if (events.length === 0) return { error: "Choose at least one event" };
  let secret: string;
  try {
    // The SSRF guard runs inside createWebhook and is re-run at delivery.
    ({ secret } = await createWebhook(db, { url, events, createdBy: admin.id }));
  } catch (e) {
    if (e instanceof SsrfError) return { error: webhookUrlRefusal(e.message) };
    throw e;
  }
  revalidatePath("/settings/api-keys");
  return { secret };
}

export async function setWebhookEnabledAction(
  id: string,
  enabled: boolean,
): Promise<ActionState> {
  await requireAdminActionUser();
  if (!(await setWebhookEnabled(db, id, enabled))) return { error: WEBHOOK_GONE };
  revalidatePath("/settings/api-keys");
  return { ok: true };
}

/** Mint a fresh signing secret, shown ONCE; the old one stops verifying. */
export async function rotateWebhookSecretAction(id: string): Promise<SecretFormState> {
  await requireAdminActionUser();
  if (!(await getWebhook(db, id))) return { error: WEBHOOK_GONE };
  const { secret } = await rotateWebhookSecret(db, id);
  revalidatePath("/settings/api-keys");
  return { secret };
}

export async function deleteWebhookAction(id: string): Promise<ActionState> {
  await requireAdminActionUser();
  if (!(await deleteWebhook(db, id))) return { error: WEBHOOK_GONE };
  revalidatePath("/settings/api-keys");
  return { ok: true };
}

/** A blank field clears that piece; no logo file keeps the stored one. */
export async function saveBrandingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAdminActionUser();
  const file = formData.get("logo");
  const logo = file instanceof File && file.size > 0 ? file : null;
  try {
    // Refuse before reading the bytes into memory; validateLogo checks again.
    if (logo && logo.size > LOGO_MAX_BYTES) {
      throw new InvalidSettingsError(
        `The logo is ${Math.ceil(logo.size / 1024)} KB; the limit is ${LOGO_MAX_BYTES / 1024} KB`,
      );
    }
    await saveBranding(db, {
      name: String(formData.get("name") ?? ""),
      accent: String(formData.get("accent") ?? ""),
      supportEmail: String(formData.get("supportEmail") ?? ""),
      footer: String(formData.get("footer") ?? ""),
      logo: logo ? Buffer.from(await logo.arrayBuffer()) : undefined,
      removeLogo: formData.get("removeLogo") === "on",
    });
  } catch (e) {
    if (e instanceof InvalidSettingsError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings");
  return { notice: "Branding saved." };
}
