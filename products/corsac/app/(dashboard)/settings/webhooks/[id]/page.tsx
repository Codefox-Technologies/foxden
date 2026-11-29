import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { formatDateTime } from "@codefox/shared/format";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { getWebhook, listWebhookDeliveries } from "@/lib/webhooks/service";
import { Chip } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine, SectionHead } from "@/packages/brand/react/Frame";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import s from "../../settings.module.css";

export const metadata: Metadata = { title: "Webhook deliveries" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const delivered = (code: number | null) => code !== null && code >= 200 && code < 300;

export default async function WebhookDeliveriesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdminPageUser();
  const { id } = await params;
  const hook = await getWebhook(db, id);
  if (!hook) notFound();
  const deliveries = await listWebhookDeliveries(db, id, { limit: PAGE_SIZE });
  const failed = deliveries.filter((d) => !delivered(d.statusCode)).length;

  return (
    <>
      <HeadBand composition="record" className={dash.band}>
        <PageHeader
          back={{ href: "/settings/webhooks", label: "Webhooks" }}
          title={hook.url}
          state={<Chip tone={hook.enabled ? "success" : "quiet"}>{hook.enabled ? "Enabled" : "Paused"}</Chip>}
          description={
            deliveries.length
              ? `${plural(deliveries.length, "delivery attempt")}, ${failed} not accepted`
              : "No delivery attempts yet"
          }
        />
        <ScopeLine scope={plural(hook.events.length, "event")}>
          : {hook.events.join(", ")} · the {PAGE_SIZE} most recent attempts, newest first
        </ScopeLine>
      </HeadBand>

      <div className={s.body}>
        <section className={s.list}>
          <SectionHead
            title="Delivery attempts"
            count={deliveries.length}
            aside="A failed attempt is retried with backoff; each try is its own row."
          />
          <Table caption="Delivery attempts" layout="fixed" stack>
            <THead>
              <Tr>
                <Th width={220}>Event</Th>
                <Th width={90} numeric>
                  Attempt
                </Th>
                <Th width={140}>Response</Th>
                <Th>Body</Th>
                <Th width={190}>Sent</Th>
              </Tr>
            </THead>
            <TBody>
              {deliveries.length === 0 ? (
                <TableEmpty columns={5} bare hint="Nothing has been sent to this endpoint yet." />
              ) : (
                deliveries.map((d) => (
                  <Tr key={d.id}>
                    <Td>
                      <code className="fx-code">{d.event}</code>
                    </Td>
                    <Td numeric>{d.attempt}</Td>
                    <Td>
                      <Chip tone={delivered(d.statusCode) ? "success" : "danger"}>
                        {d.statusCode ?? "No response"}
                      </Chip>
                    </Td>
                    <Td title={d.responseSnippet ?? undefined}>
                      {d.responseSnippet ? <code className="fx-code">{d.responseSnippet}</code> : "Empty"}
                    </Td>
                    <Td>{formatDateTime(d.createdAt)}</Td>
                  </Tr>
                ))
              )}
            </TBody>
          </Table>
        </section>
      </div>
    </>
  );
}
