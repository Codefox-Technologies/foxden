import type { Metadata } from "next";
import Link from "next/link";
import { formatDate } from "@codefox/shared/format";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { listWebhooks, WEBHOOK_EVENTS } from "@/lib/webhooks/service";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine, SectionHead } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { webhookEventLabel } from "@/lib/webhooks/labels";
import CreateWebhookForm from "./CreateWebhookForm";
import WebhookControls from "./WebhookControls";
import s from "../settings.module.css";
import { orgName } from "@/lib/config/org";
import { playgroundOn, SWITCHED_OFF_ON_PLAYGROUND } from "@/lib/playground";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "Webhooks" };
export const dynamic = "force-dynamic";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default async function SettingsWebhooksPage() {
  await requireAdminPageUser();
  // The playground calls out to nobody: no row in the menu, and the page, if reached, says so.
  if (playgroundOn())
    return (
      <>
        <HeadBand composition="collection" className={dash.band}>
          <PageHeader title="Webhooks" description={SWITCHED_OFF_ON_PLAYGROUND} />
        </HeadBand>
        <div className={s.body}>
          <ReadOnlyNote data-testid="webhooks-playground">{SWITCHED_OFF_ON_PLAYGROUND}</ReadOnlyNote>
        </div>
      </>
    );
  // Never spread a webhook row into the client tree: it carries the
  // encrypted secret. Only these fields cross the boundary.
  const hooks = (await listWebhooks(db)).map((w) => ({
    id: w.id,
    url: w.url,
    events: w.events,
    enabled: w.enabled,
    createdAt: w.createdAt,
  }));
  const paused = hooks.filter((h) => !h.enabled).length;

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader
          title="Webhooks"
          description={`${plural(hooks.length, "endpoint")}${hooks.length ? `, ${hooks.length - paused} enabled and ${paused} paused` : ""}`}
        />
        <ScopeLine scope={orgName()}>
          , endpoints told when a document moves · a paused endpoint is skipped, and nothing queues for it
        </ScopeLine>
      </HeadBand>

      <div className={s.body}>
        <section className={s.list}>
          <SectionHead title="Endpoints" count={hooks.length} aside="Open an endpoint to see its delivery attempts." />
          <Table caption="Webhook endpoints" layout="fixed" stack="line">
            <THead>
              <Tr>
                <Th>Endpoint</Th>
                <Th width={120}>Status</Th>
                <Th width={130}>Registered</Th>
                <Th width={56}>
                  <span className="fx-sr-only">Actions</span>
                </Th>
              </Tr>
            </THead>
            <TBody>
              {hooks.length === 0 ? (
                <TableEmpty
                  columns={4}
                  bare
                  title="No endpoints yet"
                  hint="Register one below and Corsac will tell it when a document is sent, signed or sealed."
                />
              ) : (
                hooks.map((h) => (
                  <Tr key={h.id} href={withBasePath(`/settings/webhooks/${h.id}`)}>
                    <Td>
                      <IdentCell
                        title={<Link href={`/settings/webhooks/${h.id}`}>{h.url}</Link>}
                        titleText={h.url}
                        sub={<span title={h.events.join(", ")}>{h.events.map(webhookEventLabel).join(", ")}</span>}
                      />
                    </Td>
                    <Td>
                      <Chip tone={h.enabled ? "success" : "quiet"}>{h.enabled ? "Enabled" : "Paused"}</Chip>
                    </Td>
                    <Td>{formatDate(h.createdAt)}</Td>
                    <Td align="end">
                      <WebhookControls id={h.id} url={h.url} enabled={h.enabled} />
                    </Td>
                  </Tr>
                ))
              )}
            </TBody>
          </Table>
        </section>

        <SettingsSection title="Register an endpoint" description="Choose the events it is sent; you can pause or delete it later.">
          <CreateWebhookForm events={[...WEBHOOK_EVENTS]} />
        </SettingsSection>
      </div>
    </>
  );
}
