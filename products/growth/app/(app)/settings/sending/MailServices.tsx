import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { ServiceRowActions } from "@/components/delivery/ServiceControls";
import { AddService } from "@/components/delivery/AddService";
import { ServiceChips } from "@/components/delivery/ServiceChips";
import { ServiceName } from "@/components/settings/ServiceName";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { practiceAllowed } from "@/lib/delivery/drivers/practice";
import { listServiceRows, replacingWords } from "@/lib/delivery/services";
import { serviceView } from "@/lib/delivery/views";
import { FALLBACK_RULE, SES_POLICY, SES_STEPS } from "@/lib/delivery/words";
import { reportsView } from "@/lib/delivery/reports/setup";
import { weekWords } from "@/lib/delivery/reports/words";
import { BounceMailbox } from "./BounceMailbox";
import { addServiceAction, checkServiceAction, removeServiceAction, stopUsingServiceAction, testServiceAction, chooseServiceAction } from "./services/actions";

const HOW: Readonly<Record<string, string>> = { ses: "Amazon SNS", postmark: "Postmark webhooks", sendgrid: "SendGrid events", mailbox: "Bounce mailbox", resend: "Resend webhook", none: "No reports" };

/**
 * Foxden's own mail service is set in Foxden Admin (or this server's settings), never changed here. A service's
 * key is never shown again.
 */
export async function MailServices() {
  const rows = await listServiceRows(getDb());
  const services = rows.map(serviceView);
  const refused = services.filter((s) => s.use && s.state === "refused");
  const reports = await Promise.all(rows.map((r) => reportsView(getDb(), r)));

  return (
    <>
      {refused.map((s) => (
        <Alert key={s.id} tone="danger" title={`${s.name} stopped your account`} role="note" live="off">
          {s.stateWords ? `"${s.stateWords}" ` : ""}Emails through it are paused; nothing moved to another service. Look at your account with the provider before you resume them.
        </Alert>
      ))}

      <SettingsSection
        id="services"
        title="Mail services"
        description={`The services ${HEAD.name} sends through, and which takes over.`}
        actions={
          <AddService
            action={addServiceAction}
            practiceOffered={practiceAllowed()}
            sesSteps={[...SES_STEPS]}
            sesPolicy={SES_POLICY}
            about={`${HEAD.name} asks the provider whether it can carry your mail before it saves anything, and sends nothing. ${FALLBACK_RULE}`}
          />
        }
      >
        <SettingItems label="Mail services">
          {services.map((s) => (
            <SettingItem
              key={s.id}
              title={
                <Link asChild>
                  <NextLink href={`/settings/sending/services/${s.id}`}>
                    <ServiceName service={s.kind} fallback="mail">{s.name}</ServiceName>
                  </NextLink>
                </Link>
              }
              sub={
                <>
                  {s.kindLine}
                  {s.practice ? ", a practice service" : ""}
                  {s.checkedAt ? (
                    <>
                      . Checked <LocalTime at={s.checkedAt.toISOString()} format="relative" />
                    </>
                  ) : null}
                </>
              }
              aside={<ServiceChips view={s} />}
              actions={
                <ServiceRowActions
                  menu={{
                    name: s.name,
                    use: s.use,
                    suite: s.suite,
                    replacesMain: replacingWords(rows, s.id, "main"),
                    replacesFallback: replacingWords(rows, s.id, "fallback"),
                    makeMain: chooseServiceAction.bind(null, s.id, "main"),
                    makeFallback: chooseServiceAction.bind(null, s.id, "fallback"),
                    stop: stopUsingServiceAction.bind(null, s.id),
                    check: checkServiceAction.bind(null, s.id),
                    test: testServiceAction.bind(null, s.id),
                    remove: removeServiceAction.bind(null, s.id),
                  }}
                />
              }
            />
          ))}
        </SettingItems>
        <p className="growth-muted growth-measure growth-after-list">{FALLBACK_RULE}</p>
      </SettingsSection>

      <SettingsSection
        id="reports"
        title="Bounces and complaints"
        description={`How each service tells ${HEAD.name} what came back. A hard bounce, a complaint or an unsubscribe at the provider puts the address on the do-not-mail list, whatever service carried it; soft bounces in a row do too. The counts are the last 7 days.`}
      >
        <Table embedded caption="How each service's reports come" layout="fixed" stack="line">
          <THead>
            <Tr>
              <Th>Service</Th>
              <Th width={190}>How its reports come</Th>
              <Th width={120}>Last report</Th>
              <Th width={70} numeric title="Hard bounces in the last 7 days">
                Hard
              </Th>
              <Th width={70} numeric title="Soft bounces in the last 7 days">
                Soft
              </Th>
              <Th width={100} numeric title="Complaints in the last 7 days">
                Complaints
              </Th>
            </Tr>
          </THead>
          <TBody>
            {services.map((s, i) => {
              const r = reports[i]!;
              const how = HOW[r.source ?? "none"]!;
              return (
                <Tr key={s.id}>
                  <Td>
                    <Link asChild>
                      <NextLink href={`/settings/sending/services/${s.id}`}>
                    <ServiceName service={s.kind} fallback="mail">{s.name}</ServiceName>
                  </NextLink>
                    </Link>
                  </Td>
                  <Td label="How its reports come">
                    <Chip size="sm" tone={r.setUp ? "success" : "quiet"}>
                      {r.setUp ? (r.source === "ses" ? (r.confirmedAt ? "Amazon SNS, confirmed" : "Amazon SNS, not confirmed") : how) : r.source ? `${how}, not set up` : "No reports"}
                    </Chip>
                  </Td>
                  <Td label="Last report">{r.lastReportAt ? <LocalTime at={r.lastReportAt.toISOString()} format="relative" /> : "None yet"}</Td>
                  <Td label="Hard, 7 days" numeric title={weekWords(r.week)}>
                    {r.week.hard}
                  </Td>
                  <Td label="Soft, 7 days" numeric title={weekWords(r.week)}>
                    {r.week.soft}
                  </Td>
                  <Td label="Complaints, 7 days" numeric title={weekWords(r.week)}>
                    {r.week.complaint}
                  </Td>
                </Tr>
              );
            })}
          </TBody>
        </Table>
        <p className="growth-muted growth-measure growth-after-list">
          Gmail tells no sender who marked an email as spam; its Postmaster Tools show your rate. Google asks bulk senders to stay under 0.1% and never reach 0.3%.
        </p>
      </SettingsSection>
      <BounceMailbox />
    </>
  );
}
