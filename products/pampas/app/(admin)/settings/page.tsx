import type { Metadata } from "next";
import NextLink from "next/link";
import type { ReactNode } from "react";
import { desc, eq } from "drizzle-orm";
import { reauthMethod } from "@/lib/auth/reauth";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { settingsInAdmin } from "@/lib/config/in-admin";
import { db } from "@/lib/db/client";
import { apiKeys, instanceSettings } from "@/lib/db/schema";
import { getPairing } from "@/lib/destinations/pairing";
import { listActivity } from "@/lib/audit/feed";
import { serverCaptchaKeys } from "@/lib/anti-spam/captcha-keys";
import {
  clearCaptchaKeysAction,
  clearPairingAction,
  createApiKeyAction,
  reauthAction,
  revokeApiKeyAction,
  saveCaptchaKeysAction,
  setPairingAction,
  updateInstanceSettingsAction,
} from "./actions";
import { ActivityTimeline } from "../activity/ActivityTimeline";
import { ApiKeysCard } from "./ApiKeysCard";
import { CaptchaCard } from "./CaptchaCard";
import { InstanceSettingsCard } from "./InstanceSettingsCard";
import { PairingCard } from "./PairingCard";
import { CUSTOMERS } from "@/lib/destinations/words";
import { settingsRows } from "./menu";
import { SettingsMenu } from "@/packages/brand/react/Layouts";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, SectionHead, SettingsGroup } from "@/packages/brand/react/Frame";
import { buttonClass } from "@/packages/brand/react/controls";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { SERVER_SETUP_COPY, SETTINGS_GROUPS } from "@codefox/shared/access";
import { accountFace, orgName, serverSetupUrl, workspaceBrand, workspaceSetInAdmin } from "@/lib/config/org";

export const metadata: Metadata = { title: "Settings" };

export const dynamic = "force-dynamic";

/** An instant for a client card, which draws it with LocalTime in the reader's zone. */
function stamp(date: Date): string {
  return date.toISOString();
}

const [, workspacePart, serverPart] = SETTINGS_GROUPS;

/** Where a section stops when its menu row is followed: clear of the page bar, and below 900px of the phone bar the
 *  page bar sits under (`--fx-topbar-h`), so the section's heading is never drawn behind either. */
const SECTION_STOP = "scroll-mt-[calc(var(--fx-topbar-h)+5rem)] min-[900px]:scroll-mt-20";

/** One section of the page, at the address its menu row leads to. */
function Section({ id, children }: { id: string; children: ReactNode }) {
  return <section id={id} className={`min-w-0 ${SECTION_STOP}`}>{children}</section>;
}

export default async function SettingsPage() {
  const user = await requireAdminPageUser();
  const [pairing, activity, identityRows, keyRows] = await Promise.all([
    getPairing("fennec"),
    listActivity(),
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
  const inAdmin = settingsInAdmin();
  const setupUrl = serverSetupUrl();
  // The menu beside the page (`settingsRows`): a row into Admin's console is offered to the suite's Owner only.
  const face = await accountFace({ email: user.email, name: user.name });

  // The captcha keys are kept here only by a Pampas that runs alone with none in its server's file: connected they are
  // Admin's to set, and a server's own file wins, so in both cases there is nothing here to edit.
  const ownsCaptcha = !setupUrl && !serverCaptchaKeys();
  const ownCaptcha = identity?.captchaProvider && identity.captchaSiteKey ? { provider: identity.captchaProvider, siteKey: identity.captchaSiteKey } : null;
  // Paired with the server, there is nothing to pair or remove here.
  const pairedByServer = pairing?.source === "server";
  const nav = settingsRows({ inAdmin, serverUrl: setupUrl, profileUrl: face.profileHref, opensAdmin: face.owner === true, captcha: ownsCaptcha, pairing: !pairedByServer });

  return (
    <>
      <HeadBand>
        <PageHeader
          title="Settings"
          description={pairedByServer ? "Who operates the forms, API keys and the activity log." : `Who operates the forms, the link to ${CUSTOMERS}, API keys and the activity log.`}
        />
      </HeadBand>
      <div className="fx-settings-layout-frame px-(--fx-page-px) pb-14 pt-6">
        <div className="fx-settings-layout">
          <SettingsMenu nav={nav} label="Settings sections" linkAs={NextLink} headingLevel={2} className="sticky top-20" />
          <div className="fx-settings-layout-content">
            <SectionHead title={workspacePart.label} aside={workspacePart.blurb} />
            <Section id="operator">
              <InstanceSettingsCard
                orgName={identity?.orgName?.trim() || ""}
                companyName={orgName()}
                companyNameSetInAdmin={workspaceSetInAdmin()}
                operatorContact={identity?.operatorContact?.trim() || ""}
                companyContact={workspaceBrand()?.supportEmail ?? null}
                save={updateInstanceSettingsAction}
              />
            </Section>
            {pairedByServer ? null : <Section id="fennec">
              <PairingCard
                pairing={
                  pairing
                    ? {
                        baseUrl: pairing.baseUrl,
                        pairedAt: stamp(pairing.pairedAt),
                        lastOkAt: pairing.lastOkAt ? stamp(pairing.lastOkAt) : null,
                      }
                    : null
                }
                setPairing={setPairingAction}
                clearPairing={clearPairingAction}
                reauth={reauthAction}
                reauthMethod={reauthMethod(user)}
              />
            </Section>}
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
              <section id="updates" aria-label="Updates" className={`min-w-0 ${SECTION_STOP}`}>
                <UpdatesPanel app="pampas" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
              </section>
            )}
            {ownsCaptcha ? (
              <Section id="captcha">
                <CaptchaCard saved={ownCaptcha} save={saveCaptchaKeysAction} clear={clearCaptchaKeysAction} />
              </Section>
            ) : null}
            <Section id="api-keys">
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
            </Section>
            <Section id="activity">
              <SettingsGroup title="Activity log" description="What people, API keys and the server did, across every form, newest first.">
                {activity.length > 0 ? (
                  <div className="px-4 py-3">
                    <Accordion
                      type="multiple"
                      flush
                      items={[{
                        value: "log",
                        title: activity.length === 1 ? "1 event" : `The latest ${activity.length} events`,
                        content: <ActivityTimeline rows={activity} />,
                      }]}
                    />
                  </div>
                ) : <p className="fx-hint px-4 py-3">Nothing recorded yet.</p>}
              </SettingsGroup>
            </Section>
          </div>
        </div>
      </div>
    </>
  );
}
