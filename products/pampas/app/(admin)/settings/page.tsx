import type { Metadata } from "next";
import { desc, eq } from "drizzle-orm";
import { adminUsageUrl, aiMode } from "@/lib/ai/client";
import { reauthMethod } from "@/lib/auth/reauth";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { adminPeopleUrl, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { apiKeys, instanceSettings } from "@/lib/db/schema";
import { getPairing } from "@/lib/destinations/pairing";
import { FONT_CATALOG } from "@/lib/fonts/catalog";
import { listFonts } from "@/lib/fonts/service";
import { serverCaptchaKeys } from "@/lib/anti-spam/captcha-keys";
import {
  clearCaptchaKeysAction,
  clearPairingAction,
  createApiKeyAction,
  installFontAction,
  reauthAction,
  removeFontAction,
  revokeApiKeyAction,
  saveCaptchaKeysAction,
  setPairingAction,
  updateInstanceSettingsAction,
} from "./actions";
import { ApiKeysCard } from "./ApiKeysCard";
import { CaptchaCard, type CaptchaCardState } from "./CaptchaCard";
import { FontsCard } from "./FontsCard";
import { AiUsageCard } from "./AiUsageCard";
import { InstanceSettingsCard } from "./InstanceSettingsCard";
import { PairingCard } from "./PairingCard";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, SectionHead, SettingsGroup, SettingsRow, SuiteManagedRow } from "@/packages/brand/react/Frame";
import { buttonClass } from "@/packages/brand/react/controls";
import { Alert } from "@/packages/brand/react/Notice";
import { SERVER_SETUP_COPY, SETTINGS_GROUPS } from "@codefox/shared/access";
import { orgName, serverSetupUrl, workspaceBrand, workspaceSetInAdmin } from "@/lib/config/org";

export const metadata: Metadata = { title: "Settings" };

export const dynamic = "force-dynamic";

/** The settings column's reading width. It starts on the same pixel as every other page's title and body (canon 4, one
 *  frame); only its right edge stops short, because a settings row wider than this is harder to read, not easier. */
const COLUMN = 960;

/** An instant for a client card, which draws it with LocalTime in the reader's zone. */
function stamp(date: Date): string {
  return date.toISOString();
}

const [, workspacePart, serverPart] = SETTINGS_GROUPS;

export default async function SettingsPage() {
  const user = await requireAdminPageUser();
  const mode = aiMode();
  const [pairing, fonts, identityRows, keyRows] = await Promise.all([
    getPairing("fennec"),
    listFonts(),
    db.select({
      orgName: instanceSettings.orgName,
      operatorContact: instanceSettings.operatorContact,
      captchaProvider: instanceSettings.captchaProvider,
      captchaSiteKey: instanceSettings.captchaSiteKey,
    })
      .from(instanceSettings)
      .where(eq(instanceSettings.id, "default"))
      .limit(1),
    // Never the digest — the card only ever sees display fields.
    db.select({
      id: apiKeys.id,
      label: apiKeys.label,
      scope: apiKeys.scope,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
    })
      .from(apiKeys)
      .orderBy(desc(apiKeys.createdAt)),
  ]);
  const identity = identityRows[0];
  // Codefox Admin manages people (PEOPLE_MANAGED_BY=admin): one row says so and leads there. The roster is Admin's page.
  const peopleUrl = adminPeopleUrl();
  // The Server part leads to Admin while Admin is connected, and
  // Pampas' updates go with it (product owner): Admin shows every product's version from one page.
  const setupUrl = serverSetupUrl();

  // Captcha keys: Admin's to set while it is connected (they go in the server's settings file, and its Pampas page
  // is where); alone, the server's file wins where it holds keys, else Pampas keeps its own (CaptchaCard).
  const serverCaptcha = serverCaptchaKeys();
  const ownCaptcha = identity?.captchaProvider && identity.captchaSiteKey ? { provider: identity.captchaProvider, siteKey: identity.captchaSiteKey } : null;
  const captcha: CaptchaCardState = setupUrl
    ? { kind: "admin", href: new URL("/products/pampas", setupUrl).toString(), inUse: serverCaptcha?.provider ?? ownCaptcha?.provider ?? null }
    : serverCaptcha
      ? { kind: "server", provider: serverCaptcha.provider }
      : { kind: "own", saved: ownCaptcha };

  return (
    <>
      <HeadBand>
        <PageHeader
          title="Settings"
          description="Who runs this server, the fonts forms can use, API keys, AI and captcha, and the link to Fennec."
        />
      </HeadBand>
      {/* The suite's parts, in the suite's order (`SETTINGS_GROUPS`): how Pampas is set up for the team, then what
          belongs to the server. Pampas has no page of a person's own choices, so there is no You part to draw. */}
      <div className="grid min-w-0 gap-6 px-(--fx-page-px) pb-14 pt-6" style={{ maxWidth: `calc(${COLUMN}px + 2 * var(--fx-page-px))` }}>
        <SectionHead title={workspacePart.label} aside={workspacePart.blurb} />
        <InstanceSettingsCard
          orgName={identity?.orgName?.trim() || ""}
          companyName={orgName()}
          companyNameSetInAdmin={workspaceSetInAdmin()}
          operatorContact={identity?.operatorContact?.trim() || ""}
          companyContact={workspaceBrand()?.supportEmail ?? null}
          save={updateInstanceSettingsAction}
        />
        <FontsCard
          catalog={FONT_CATALOG}
          installed={fonts.map((font) => ({
            id: font.id,
            family: font.family,
            weights: font.weights,
          }))}
          install={installFontAction}
          remove={removeFontAction}
        />
        <SettingsGroup title="People and access">
          {peopleUrl ? (
            <SuiteManagedRow
              label="People are managed in Foxden Admin"
              hint="Who can use Pampas, and at which level, is decided there. A change reaches Pampas at the person's next sign-in, or within five minutes."
              href={peopleUrl}
            />
          ) : (
            <SettingsRow
              label="People are not managed on a page yet"
              hint="Pampas has no members page of its own: people sign in through this server's sign-in, and the first manager is named when the server is set up. Connect Foxden Admin to add people and set their levels for the whole suite in one place."
            />
          )}
        </SettingsGroup>
        <PairingCard
          pairing={
            pairing
              ? {
                  baseUrl: pairing.baseUrl,
                  pairedAt: stamp(pairing.pairedAt),
                  lastOkAt: pairing.lastOkAt ? stamp(pairing.lastOkAt) : null,
                  source: pairing.source,
                }
              : null
          }
          setPairing={setPairingAction}
          clearPairing={clearPairingAction}
          reauth={reauthAction}
          reauthMethod={reauthMethod(user)}
        />
        <SectionHead title={serverPart.label} aside={serverPart.blurb} />
        {setupUrl ? (
          <Alert
            tone="info"
            size="sm"
            title={SERVER_SETUP_COPY.title}
            action={<a className={buttonClass({ size: "sm" })} href={setupUrl} target="_blank" rel="noreferrer">{SERVER_SETUP_COPY.link}</a>}
          >
            {SERVER_SETUP_COPY.body} Pampas&apos; version and updates are in Foxden Admin too.
          </Alert>
        ) : (
          <section id="updates" aria-label="Updates">
            <UpdatesPanel app="pampas" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
          </section>
        )}
        <CaptchaCard state={captcha} save={saveCaptchaKeysAction} clear={clearCaptchaKeysAction} />
        <AiUsageCard mode={mode} adminUsageUrl={adminUsageUrl()} />
        <ApiKeysCard
          keys={keyRows.map((key) => ({
            id: key.id,
            label: key.label,
            scope: key.scope,
            createdAt: stamp(key.createdAt),
            lastUsedAt: key.lastUsedAt ? stamp(key.lastUsedAt) : null,
            revoked: key.revokedAt !== null,
          }))}
          create={createApiKeyAction}
          revoke={revokeApiKeyAction}
        />
      </div>
    </>
  );
}
