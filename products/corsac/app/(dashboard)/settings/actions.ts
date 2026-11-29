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
import { retryJob } from "@/lib/jobs/service";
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
 * Settings-hub mutations: thin server actions delegating 1:1 to lib
 * services, one action per concern. Every one of them re-checks admin
 * itself — a server action is an endpoint, and neither the (dashboard)
 * layout nor the page guard runs before a POST reaches the handler.
 */

/**
 * A form whose success IS a secret. The plaintext lives in this response
 * and nowhere else — the DB holds a digest (API keys) or a secretbox
 * ciphertext (webhooks), so a reload can never show it again.
 */
type SecretFormState = ActionState<{ secret?: string }>;

const WEBHOOK_GONE = "That webhook no longer exists.";

/** Blank and non-numeric inputs are settings errors, same as bad bounds. */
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
  // Who a Vulpes room's signed documents go to: refused before anything is
  // written, recorded (from, to) in admin_events when it changes, and left as
  // it is by a post that does not carry the field.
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
        retentionYears: numberField(formData, "retentionYears", "Retention"),
      });
      if (libraryRoomDelivery !== null) await setLibraryRoomDelivery(tx, admin.id, libraryRoomDelivery);
      // What is filed in Vulpes Library: only a post from the form that draws the box changes it.
      // The one choice of three (lib/library/filing-from.ts): "none" keeps which documents it took, for next time.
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
 * Set which origins may frame the signing page (embedded signing). Entries are
 * validated by `updateInstanceSettings`: a wildcard or anything but a bare
 * origin refuses the whole save, so a typo cannot widen who may frame it.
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
  revalidatePath("/settings/organization");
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
    // The passphrase is read here and handed straight to the importer —
    // it is never logged, echoed back, or stored.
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

// Users & invites

/**
 * Invite someone to this instance. The invite row and its email are one
 * transaction: an emailed token always has a row behind it, and a row is
 * never orphaned without its mail. The raw token exists only in the URL
 * inside the enqueued message — it is never logged or returned here.
 *
 * The address is trimmed but never re-cased: it becomes the account's login
 * identity, and login matches exactly. The duplicate check is case-insensitive
 * anyway, because "already has an account" is about the person, not the bytes.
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
  // No mail service: the invitation exists and its link works, but nothing was emailed. Say so, and hand over
  // the link (shown once, here) for the admin to pass on, never "Invitation sent".
  if (mailIsOff()) {
    return { notice: `Invitation created for ${email} (${ROLE_COPY[role].label}). ${MAIL_OFF_COPY} Send them this link yourself: ${url}` };
  }
  // Names the recipient AND the role. The bare shared string
  // (`MEMBERSHIP_COPY.inviteSent`) is Arctic's, where no mail is sent and there
  // is nothing to name; here an email really did go out, and saying to whom —
  // and as what — is the confirmation an admin needs to see they picked right.
  return { notice: `Invitation sent to ${email} (${ROLE_COPY[role].label}).` };
}

/** Withdraw a live invitation. Admin-only, like every other action here. */
export async function revokeInviteAction(inviteId: string): Promise<{ error?: string }> {
  await requireAdminActionUser();
  const managed = peopleChangeRefusalText();
  if (managed) return { error: managed };
  await revokeInvite(db, inviteId);
  revalidatePath("/settings/people");
  return {};
}

/**
 * Promote or demote an existing user. The last-admin guard lives in
 * `setUserRole` (transactional), not here — this action only translates its
 * refusal into an inline message.
 */
export async function setUserRoleAction(userId: string, role: string): Promise<ActionState> {
  await requireAdminActionUser();
  const managed = peopleChangeRefusalText();
  if (managed) return { error: managed };
  if (!isRole(role)) return { error: "Unknown role" };
  // Self-demotion needs no special case: an admin removing their own admin is
  // allowed while another remains, and is the last-admin refusal when not.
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

/**
 * Switch an account off, or back on. The last-admin guard and the session
 * teardown both live in `setUserActive` (transactional) — this action only
 * translates its refusal into an inline message.
 */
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

// API keys

/** A new key's expiry in days, from the form. Blank / 0 / non-numeric: never expires. */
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
 * Mint a key for an agent, from Settings → People (0033). The key acts as the
 * agent; this admin is the actor on its `admin_events` row, and the plaintext
 * is in this response only. `createAgentApiKey` refuses a person, so a
 * person's key stays one only they have seen. Revoked on Settings → API keys
 * like any other.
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

// Webhooks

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
  revalidatePath("/settings/webhooks");
  return { secret };
}

/** Pause/resume delivery. A paused hook misses events; nothing queues up. */
export async function setWebhookEnabledAction(
  id: string,
  enabled: boolean,
): Promise<ActionState> {
  await requireAdminActionUser();
  if (!(await setWebhookEnabled(db, id, enabled))) return { error: WEBHOOK_GONE };
  revalidatePath("/settings/webhooks");
  return { ok: true };
}

/** Mint a fresh signing secret, shown ONCE; the old one stops verifying. */
export async function rotateWebhookSecretAction(id: string): Promise<SecretFormState> {
  await requireAdminActionUser();
  if (!(await getWebhook(db, id))) return { error: WEBHOOK_GONE };
  const { secret } = await rotateWebhookSecret(db, id);
  revalidatePath("/settings/webhooks");
  return { secret };
}

export async function deleteWebhookAction(id: string): Promise<ActionState> {
  await requireAdminActionUser();
  if (!(await deleteWebhook(db, id))) return { error: WEBHOOK_GONE };
  revalidatePath("/settings/webhooks");
  return { ok: true };
}

// Jobs

/**
 * Put a failed or dead job back in the queue (§9). retryJob is the whole
 * guard: it only touches failed/dead rows, so a job that finished — or
 * that a worker is holding right now — is never reset out from under the
 * lease. A refusal is a stale page, not an error worth dwelling on.
 */
export async function retryJobAction(id: string): Promise<ActionState> {
  await requireAdminActionUser();
  if (!(await retryJob(db, id))) return { error: "Only a failed or dead job can be retried." };
  revalidatePath("/settings/jobs");
  return { ok: true };
}

/**
 * Set where new documents start on the ladder.
 *
 * Existing documents are untouched, deliberately: a default is about what
 * happens next, and quietly re-levelling somebody's paper because an admin
 * changed a setting is exactly the kind of thing migration 0015 was written to
 * avoid doing.
 */
export async function setDefaultSharingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireAdminActionUser();
  try {
    // The ladder's values only, and private on the playground (lib/settings-changes.ts).
    await setDefaultSharing(db, String(formData.get("defaultSharing") ?? ""));
  } catch (e) {
    if (e instanceof InvalidSettingsError) return { error: e.message };
    throw e;
  }
  revalidatePath("/settings/sharing");
  return { notice: ORGANIZATION_COPY.saved };
}

/**
 * Organisation branding (what counterparties see). A blank field clears that
 * piece; a new logo file replaces the stored one, "remove" drops it, and no
 * file keeps it. Admin only; refusals render inline and change nothing.
 */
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
  revalidatePath("/settings/organization");
  return { notice: "Branding saved." };
}
