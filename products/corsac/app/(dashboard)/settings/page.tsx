import type { Metadata } from "next";
import { formatDate, formatDateTime } from "@codefox/shared/format";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { env, libraryFilingPeer } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { listSealCertificates } from "@/lib/seal/certs";
import { libraryFilingChoice } from "@/lib/library/filing-from";
import { getInstanceSettings } from "@/lib/settings";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine, SectionHead } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import ImportSealCertificateForm from "./ImportSealCertificateForm";
import InstanceSettingsForm from "./InstanceSettingsForm";
import s from "./settings.module.css";
import { orgName } from "@/lib/config/org";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

const SOURCE_LABEL: Record<string, string> = {
  generated: "Generated",
  byo_p12: "Imported P12",
};

/** SHA-256 hex as colon-separated pairs, the way certificate tools print it. */
function fingerprint(hex: string): string {
  return (hex.toUpperCase().match(/../g) ?? []).join(":");
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default async function SettingsPage() {
  await requireAdminPageUser();
  const settings = await getInstanceSettings(db);
  const certs = await listSealCertificates(db);
  const active = certs.find((c) => c.activeTo === null);

  // Counted off the same values the form below is filled with (canon 10).
  const description = [
    settings.reminderCadenceDays > 0
      ? `Reminders every ${plural(settings.reminderCadenceDays, "day")}, at most ${settings.reminderCap} per signer`
      : "Reminders off",
    `records kept ${plural(settings.retentionYears, "year")}`,
    plural(settings.tsaUrls.length, "timestamp authority", "timestamp authorities"),
  ].join(" · ");

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader title="Signing" description={description} />
        <ScopeLine scope={orgName()}>
          , this Corsac instance, for whoever runs it ·{" "}
          {active
            ? `sealing with the certificate in use since ${formatDate(active.activeFrom)}`
            : "no seal certificate yet"}
        </ScopeLine>
      </HeadBand>

      <div className={s.body}>
        <SettingsSection
          title="Seal certificate"
          description={
            active
              ? `Every sealed PDF is signed with it. ${SOURCE_LABEL[active.source] ?? active.source}, in use since ${formatDateTime(active.activeFrom)}.`
              : "None yet. One is generated the first time a document is sealed, or import your own below."
          }
        >
          <div className={s.fields}>
            {active && (
              <CodeBlock label="Fingerprint (SHA-256)" code={fingerprint(active.fingerprintSha256)} wrap />
            )}
            <ImportSealCertificateForm />
          </div>
        </SettingsSection>

        {certs.length > 0 && (
          <section className={s.list}>
            <SectionHead
              title="Certificates"
              count={certs.length}
              aside="Retired certificates are kept so documents sealed under them keep verifying."
            />
            <Table caption="Seal certificates" layout="fixed" stack>
              <THead>
                <Tr>
                  <Th>Fingerprint (SHA-256)</Th>
                  <Th width={140}>Source</Th>
                  <Th width={110}>Status</Th>
                  <Th width={190}>In use from</Th>
                  <Th width={190}>Retired</Th>
                </Tr>
              </THead>
              <TBody>
                {certs.map((c) => (
                  <Tr key={c.id}>
                    <Td title={fingerprint(c.fingerprintSha256)}>
                      <code className="fx-code">{fingerprint(c.fingerprintSha256)}</code>
                    </Td>
                    <Td>{SOURCE_LABEL[c.source] ?? c.source}</Td>
                    <Td>
                      {c.activeTo ? <Chip tone="quiet">Retired</Chip> : <Chip tone="success">In use</Chip>}
                    </Td>
                    <Td>{formatDateTime(c.activeFrom)}</Td>
                    <Td>{c.activeTo ? formatDateTime(c.activeTo) : "Still in use"}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </section>
        )}

        <SettingsSection title="Policy" description="Applies to every document on this instance.">
          <InstanceSettingsForm
            values={{
              tsaUrls: settings.tsaUrls,
              reminderCadenceDays: settings.reminderCadenceDays,
              reminderCap: settings.reminderCap,
              retentionYears: settings.retentionYears,
              libraryRoomDelivery: settings.libraryRoomDelivery,
              libraryFiling: libraryFilingChoice(settings.libraryFiling, settings.libraryFilingFrom),
              libraryPaired: libraryFilingPeer() !== null,
            }}
          />
        </SettingsSection>
      </div>
    </>
  );
}
