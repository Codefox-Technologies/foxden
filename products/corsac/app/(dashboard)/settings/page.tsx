import type { Metadata } from "next";
import { formatDateTime } from "@codefox/shared/format";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { brandingFromRow } from "@/lib/branding";
import { libraryCorsacSecret, libraryFilingPeer } from "@/lib/config/env";
import { settingsInAdmin } from "@/lib/config/in-admin";
import { db } from "@/lib/db/client";
import { libraryFilingChoice } from "@/lib/library/filing-from";
import { playgroundOn } from "@/lib/playground";
import { listSealCertificates } from "@/lib/seal/certs";
import { getInstanceSettings } from "@/lib/settings";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import BrandingForm from "./BrandingForm";
import ImportSealCertificateForm from "./ImportSealCertificateForm";
import InstanceSettingsForm from "./InstanceSettingsForm";
import s from "./settings.module.css";

export const metadata: Metadata = { title: "Signing" };
export const dynamic = "force-dynamic";

function fingerprint(hex: string): string {
  return (hex.toUpperCase().match(/../g) ?? []).join(":");
}

export default async function SettingsPage() {
  await requireAdminPageUser();
  const settings = await getInstanceSettings(db);
  const active = (await listSealCertificates(db)).find((c) => c.activeTo === null);
  const companyUrl = settingsInAdmin().company;

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader title="Signing" />
      </HeadBand>

      <div className={s.body}>
        <SettingsSection title="Documents" description="For every document sent from here.">
          <InstanceSettingsForm
            values={{
              // Every document on the playground is private, so there is no level to choose there.
              defaultSharing: playgroundOn() ? null : settings.defaultSharing,
              tsaUrls: settings.tsaUrls,
              reminderCadenceDays: settings.reminderCadenceDays,
              reminderCap: settings.reminderCap,
              libraryRoomDelivery: settings.libraryRoomDelivery,
              libraryFiling: libraryFilingChoice(settings.libraryFiling, settings.libraryFilingFrom),
              libraryRooms: libraryCorsacSecret() !== null,
              libraryPaired: libraryFilingPeer() !== null,
            }}
          />
        </SettingsSection>

        <SettingsSection
          title="What signers see"
          description={
            companyUrl ? (
              <>
                The emails, the signing page and the verify page use the company&rsquo;s logo, colour and support address,{" "}
                <a className="fx-link" href={companyUrl} data-testid="brand-from-admin">
                  set in Admin
                </a>
                . Fill one in only when signers should see something different.
              </>
            ) : (
              "The emails, the signing page and the verify page. Leave everything empty for the standard look."
            )
          }
        >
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
          title="Seal certificate"
          description={
            active
              ? `Every sealed PDF is signed with it. ${active.source === "byo_p12" ? "Imported" : "Generated here"}, in use since ${formatDateTime(active.activeFrom)}. Documents sealed with an earlier one still verify.`
              : "One is generated the first time a document is sealed, or import your own."
          }
        >
          <div className={s.fields}>
            {active && <CodeBlock label="Fingerprint (SHA-256)" code={fingerprint(active.fingerprintSha256)} wrap />}
            <details className={s.fold}>
              <summary>Use a certificate of your own</summary>
              <ImportSealCertificateForm />
            </details>
          </div>
        </SettingsSection>
      </div>
    </>
  );
}
