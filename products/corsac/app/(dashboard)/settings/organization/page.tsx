import type { Metadata } from "next";
import { count, isNull } from "drizzle-orm";
import { ORGANIZATION_COPY, SETTINGS_PAGE_NAMES } from "@codefox/shared/access";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { brandingFromRow } from "@/lib/branding";
import { getInstanceSettings } from "@/lib/settings";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Facts, HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import BrandingForm from "./BrandingForm";
import EmbedOriginsForm from "./EmbedOriginsForm";
import s from "../settings.module.css";
import { orgName, workspaceAdminUrl } from "@/lib/config/org";
import { playgroundOn, SWITCHED_OFF_ON_PLAYGROUND } from "@/lib/playground";

export const metadata: Metadata = { title: SETTINGS_PAGE_NAMES.company };
export const dynamic = "force-dynamic";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The organization's identity and its defaults.
 *
 * All three products show these fields, in this order — that is what
 * `ACCESS_SETTINGS_IA` fixes. What each can EDIT differs honestly: Arctic
 * derives its org from a verified email domain and shows both read-only;
 * Corsac is a single-instance deployment whose name comes from the
 * environment, or from Codefox Admin when it is connected, so the name is a
 * fact here too. What an admin decides is how the signer pages look and who may
 * frame them. Where new documents start on the ladder is set on Sharing, its
 * one home.
 */
export default async function OrganizationSettingsPage() {
  await requireAdminPageUser();
  const settings = await getInstanceSettings(db);
  const pinnedByEnv = Boolean(env().EMBED_ALLOWED_ORIGINS);
  const [tally] = await db.select({ n: count() }).from(users).where(isNull(users.deactivatedAt));
  const members = tally?.n ?? 0;
  const origins = settings.embedAllowedOrigins.length;
  // With Admin connected the name is Admin's to set (lib/config/org.ts); the note below says where.
  const adminUrl = workspaceAdminUrl();

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader
          title={SETTINGS_PAGE_NAMES.company}
          description={`${plural(members, "active member")} · ${
            pinnedByEnv ? "framing set by the instance" : origins ? `${plural(origins, "site")} may frame the signing page` : "no site may frame the signing page"
          }`}
        />
        <ScopeLine scope={orgName()}>, what signers see and who may embed signing</ScopeLine>
      </HeadBand>

      <div className={s.body}>
        <SettingsSection title={ORGANIZATION_COPY.title} description={ORGANIZATION_COPY.blurb}>
          {/* Facts, not fields: the name is configuration, and a disabled input
              would imply a permission problem instead of a deployment fact. */}
          <div className={s.fields}>
            <Facts
              columns={2}
              items={[
                { label: ORGANIZATION_COPY.nameLabel, value: orgName() },
                { label: ORGANIZATION_COPY.memberCountLabel, value: members },
              ]}
            />
            {adminUrl ? (
              <ReadOnlyNote title="Set in Admin" data-testid="org-set-in-admin">
                The organization&rsquo;s name is the company&rsquo;s, set once for every product on the Company page in
                Foxden Admin. A change there shows here within a minute. The member count follows People.{" "}
                <a href={adminUrl}>Open Company in Foxden Admin</a>
              </ReadOnlyNote>
            ) : (
              <ReadOnlyNote>
                Set by this instance&rsquo;s configuration, not here: changing the name is a deployment change, made by
                whoever runs Corsac. The member count follows People.
              </ReadOnlyNote>
            )}
          </div>
        </SettingsSection>

        <SettingsSection
          title="Branding"
          description="What signers see: the invitation, reminder and completion emails, the signing page and the verify page. “Powered by Corsac Sign” stays on the signer pages. The sealed PDF and its certificate of completion are evidence and are never rebranded. Leave everything empty for the standard look."
        >
          {adminUrl ? (
            <ReadOnlyNote title="Your company brand comes from Foxden Admin" data-testid="brand-from-admin">
              A field left empty here uses the company&rsquo;s logo, colour and support address, set once on the Company
              page in Foxden Admin. Fill one in only when signers should see something different in Corsac.{" "}
              <a href={adminUrl}>Open Company in Foxden Admin</a>
            </ReadOnlyNote>
          ) : null}
          <BrandingForm
            values={{
              name: settings.brandName ?? "",
              accent: settings.brandAccent ?? "",
              supportEmail: settings.brandSupportEmail ?? "",
              footer: settings.brandFooter ?? "",
              logoUrl: brandingFromRow(settings)?.logoUrl ?? null,
            }}
          />
        </SettingsSection>

        <SettingsSection
          title="Embedding the signing page"
          description="Websites allowed to show the signing page inside their own app."
        >
          {playgroundOn() ? (
            <ReadOnlyNote data-testid="embed-playground">{SWITCHED_OFF_ON_PLAYGROUND}</ReadOnlyNote>
          ) : pinnedByEnv ? (
            <ReadOnlyNote data-testid="embed-read-only">
              Set by this instance&rsquo;s configuration, which overrides this list. Whoever runs Corsac changes it
              there.
            </ReadOnlyNote>
          ) : (
            <EmbedOriginsForm value={settings.embedAllowedOrigins} />
          )}
        </SettingsSection>
      </div>
    </>
  );
}
