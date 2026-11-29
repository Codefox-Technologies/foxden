"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createApiKey, revokeApiKey } from "@/lib/api/keys";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { confirmPassword } from "@/lib/auth/reauth";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { db } from "@/lib/db/client";
import { apiKeys, sessions, users } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/write";
import { clearPairing, type PairingActor, setPairing } from "@/lib/destinations/pairing";
import { installFont, removeFont } from "@/lib/fonts/service";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
import type { ActionState } from "@codefox/shared/http/action";
import { clearCaptchaKeys, saveCaptchaKeys, updateInstanceSettings } from "@/lib/settings/instance";

// Every action here answers with the suite ActionState. `error: "reauth_required"`
// tells the card to open the step-up dialog; any other error is display copy.

/** The signed-in admin plus their CURRENT session row (the step-up stamp lives there) and whether they have a password. */
async function currentActor(): Promise<PairingActor> {
  const user = await requireAdminPageUser();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const [row] = token
    ? await db
        .select({
          id: sessions.id,
          reauthAt: sessions.reauthAt,
          codefoxSid: sessions.codefoxSid,
          hasPassword: sql<boolean>`${users.passwordHash} is not null`,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(eq(sessions.id, sessionDigest(token)))
    : [];
  if (!row) redirect("/login");
  const { hasPassword, ...session } = row;
  return { userId: user.id, session, hasPassword };
}

export async function reauthAction(password: string): Promise<ActionState> {
  const actor = await currentActor();
  if (!rateLimitInfo("reauth", actor.userId, { max: 5, windowMs: 60_000 }).ok) {
    return { error: "Too many attempts. Wait a minute and try again." };
  }
  if (!(await confirmPassword(actor.userId, actor.session.id, password))) {
    return { error: "That password is incorrect." };
  }
  return { ok: true };
}

export async function setPairingAction(baseUrl: string, secret: string): Promise<ActionState> {
  const actor = await currentActor();
  if (!baseUrl.trim()) return { error: "Enter Fennec's base URL." };
  const result = await setPairing(actor, { kind: "fennec", baseUrl: baseUrl.trim(), secret });
  if ("error" in result) {
    if (result.error === "reauth_required") return { error: "reauth_required" };
    if (result.error === "webhook_url_blocked") {
      return { error: "That URL is not reachable from here. Use Fennec's public https URL." };
    }
    return { error: "Enter a base URL and a shared secret of at least 16 characters." };
  }
  revalidatePath("/settings");
  return { ok: true };
}

export async function clearPairingAction(): Promise<ActionState> {
  const actor = await currentActor();
  const result = await clearPairing(actor, "fennec");
  if ("error" in result) return { error: "reauth_required" };
  revalidatePath("/settings");
  return { ok: true };
}

export async function installFontAction(catalogId: string): Promise<ActionState> {
  const actor = await currentActor();
  const result = await installFont(catalogId, actor.userId);
  if ("error" in result) {
    return {
      error: result.error === "font_unknown"
        ? "That font is not in the catalog."
        : "The font could not be downloaded. Try again.",
    };
  }
  revalidatePath("/settings");
  return { ok: true };
}

export async function removeFontAction(id: string): Promise<ActionState> {
  const actor = await currentActor();
  const result = await removeFont(id, actor.userId);
  if ("error" in result) {
    return {
      error: result.error === "font_not_found"
        ? "The font could not be found."
        : "The font could not be removed. Try again.",
    };
  }
  revalidatePath("/settings");
  return { ok: true };
}

export async function createApiKeyAction(
  formData: FormData,
): Promise<{ secret: string } | { error: string }> {
  const actor = await currentActor();
  const label = String(formData.get("label") ?? "").trim();
  if (!label || label.length > 64) {
    return { error: "Give the key a label of at most 64 characters." };
  }
  const scope = formData.get("scope") === "readwrite" ? "readwrite" : "read";

  const { key } = await db.transaction(async (tx) => {
    const minted = await createApiKey(tx, { label, createdBy: actor.userId, scope });
    await writeAudit(tx, {
      actor: { type: "user", id: actor.userId },
      action: "api_key.create",
      targetType: "apiKey",
      targetId: minted.id,
      meta: { label, scope },
    });
    return minted;
  });

  revalidatePath("/settings");
  return { secret: key }; // the plaintext's only trip to the client
}

export async function revokeApiKeyAction(id: string): Promise<{ ok: true } | { error: string }> {
  const actor = await currentActor();
  const [row] = await db
    .select({ label: apiKeys.label, revokedAt: apiKeys.revokedAt })
    .from(apiKeys)
    .where(eq(apiKeys.id, id));
  if (!row) return { error: "The key could not be found." };
  if (row.revokedAt) return { error: "That key is already revoked." };

  await db.transaction(async (tx) => {
    await revokeApiKey(tx, id);
    await writeAudit(tx, {
      actor: { type: "user", id: actor.userId },
      action: "api_key.revoke",
      targetType: "apiKey",
      targetId: id,
      meta: { label: row.label },
    });
  });

  revalidatePath("/settings");
  return { ok: true };
}

export async function updateInstanceSettingsAction(input: {
  orgName: string;
  operatorContact: string;
}): Promise<ActionState> {
  const actor = await currentActor();
  // The shared path (MCP's update_instance_settings calls it too).
  await updateInstanceSettings({ type: "user", id: actor.userId }, input);
  revalidatePath("/settings");
  return { ok: true };
}

/**
 * The captcha keys kept in Pampas' own settings, for a Pampas that runs alone (`saveCaptchaKeys` says why each
 * refusal). MCP's set_captcha_keys saves through the same function.
 */
export async function saveCaptchaKeysAction(input: { provider: string; siteKey: string; secret: string }): Promise<ActionState> {
  const actor = await currentActor();
  const outcome = await saveCaptchaKeys({ type: "user", id: actor.userId }, input);
  if (!outcome.ok) {
    const name = input.provider === "turnstile" ? "Cloudflare" : "hCaptcha";
    switch (outcome.code) {
      case "admin_managed": return { error: "Foxden Admin manages this server's captcha keys. Set them on Pampas' page in Admin." };
      case "server_keys": return { error: "This server's own settings file holds captcha keys, and they are the ones in use." };
      case "provider_invalid": return { error: "Choose Cloudflare Turnstile or hCaptcha." };
      case "keys_missing": return { error: "Paste both the site key and the secret key." };
      case "keys_malformed": return { error: "A key is one line of letters and numbers, with no spaces." };
      case "secret_refused": return { error: `${name} does not know that secret key. Copy it again from the widget's page.` };
      case "mismatch": return { error: "That site key and secret key belong to different hCaptcha sites." };
    }
  }
  revalidatePath("/settings");
  return { ok: true };
}

export async function clearCaptchaKeysAction(): Promise<ActionState> {
  const actor = await currentActor();
  const outcome = await clearCaptchaKeys({ type: "user", id: actor.userId });
  if (!outcome.ok) return { error: "Foxden Admin manages this server's captcha keys." };
  revalidatePath("/settings");
  return { ok: true };
}
