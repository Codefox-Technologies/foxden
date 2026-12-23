import { closedState, submittedResponseCount } from "@/lib/forms/closing";
import { honeypotName } from "@/lib/anti-spam/honeypot";
import { captchaPublic } from "@/lib/anti-spam/captcha";
import { eq } from "drizzle-orm";
import { aiProviderForDisclosure, aiReadyForForm } from "@/lib/ai/client";
import { db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { buildDisclosure, type Disclosure } from "@/lib/privacy/disclosure";
import type { FormRow, FormVersionRow } from "./service";
import { orgName, workspaceBrand } from "@/lib/config/org";
import { env } from "@/lib/config/env";
import type { FormDefinition, Screen } from "@codefoxai/pampas-core";

/**
 * An uploaded image is stored as its same-origin path. A React embed would resolve that against the customer's site,
 * so the served payload names the forms origin.
 */
function absoluteAssetUrls(def: FormDefinition, origin: string): FormDefinition {
  const abs = <T extends string | undefined>(u: T): T => (u?.startsWith("/api/public/assets/") ? `${origin}${u}` : u) as T;
  const screen = <S extends Screen | undefined>(s: S): S => (s ? { ...s, coverImage: abs(s.coverImage) } : s);
  return {
    ...def,
    theme: { ...def.theme, logo: abs(def.theme.logo), backgroundImage: abs(def.theme.backgroundImage) },
    pages: def.pages.map((p) => ({ ...p, coverImage: abs(p.coverImage) })),
    screens: { ...def.screens, welcome: screen(def.screens.welcome), thankYou: screen(def.screens.thankYou) },
    fields: def.fields.map((f) => ({
      ...f,
      layout: { ...f.layout, splitImageUrl: abs(f.layout.splitImageUrl) },
      ...(f.options ? { options: f.options.map((o) => ({ ...o, imageUrl: abs(o.imageUrl) })) } : {}),
    })),
  };
}

export function publicFormTitle(pub: { form: Pick<FormRow, "name">; version: Pick<FormVersionRow, "definition"> }): string {
  const welcome = pub.version.definition.screens.welcome?.title?.trim();
  return welcome && !welcome.includes("@{") ? welcome : pub.form.name;
}

export async function publicFormDisclosure(pub: { form: FormRow; version: FormVersionRow }): Promise<Disclosure> {
  const [identity] = await db
    .select({ orgName: instanceSettings.orgName, operatorContact: instanceSettings.operatorContact })
    .from(instanceSettings)
    .where(eq(instanceSettings.id, "default"))
    .limit(1);
  const definition = pub.version.definition;
  return buildDisclosure({
    orgName: identity?.orgName?.trim() || orgName(),
    // The operator's own contact where set, else the company's support address from Codefox Admin, else none.
    operatorContact: identity?.operatorContact?.trim() || workspaceBrand()?.supportEmail || null,
    retention: pub.form.settings.retention ?? null,
    recordIp: pub.form.settings.recordIp !== undefined && pub.form.settings.recordIp !== "off",
    captureUtm: definition.settings.captureUtm,
    headHtmlHosts: pub.form.customHeadHosts,
    aiProvider: await aiProviderForDisclosure(),
    privacyUrl: definition.settings.privacy.url,
    privacyLine: definition.settings.privacy.line,
  });
}

/** Never any prefill: that is delivered only by the recipient drafts POST. */
export async function publicFormPayload(pub: { form: FormRow; version: FormVersionRow }) {
  const def = pub.version.definition;
  const [submitted, disclosure, ai] = await Promise.all([
    submittedResponseCount(pub.form.id),
    publicFormDisclosure(pub),
    aiReadyForForm(pub.form.settings, pub.form.passwordHash !== null),
  ]);
  const { closed, closedMessage } = closedState(pub.form.status, def, submitted, new Date(), pub.version.withdrawnAt);
  const cap = await captchaPublic();
  const capMode = pub.form.settings?.antiSpam?.captcha;
  const captcha = cap && (capMode === "always" || capMode === "on_signal") ? { captcha: { ...cap, mode: capMode } } : {};
  const gated = pub.form.passwordHash !== null;
  return { key: pub.form.key, versionNumber: pub.version.number, definition: absoluteAssetUrls(def, env().FORMS_ORIGIN), disclosure, closed, closedMessage, honeypot: honeypotName(pub.form.id), ...(ai ? { ai: true } : {}), ...captcha, ...(gated ? { passwordProtected: true } : {}) };
}
