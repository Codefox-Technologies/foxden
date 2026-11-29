import { THead, TBody, Tr } from "@brand/react/Table";
import { CheckboxGroup } from "@brand/react/Choice";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@brand/react/Dialog";
import { Facts } from "@brand/react/Frame";
import { Accordion, type AccordionItem } from "@brand/react/Navigation";
import { buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { SUITE_EVENT_CATALOGUE } from "@codefox/shared/contracts/suite-events.ts";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { ActionForm } from "@/components/action-form";
import { ConsoleRowActions, type ConsoleRowAction } from "@/components/row-actions";
import { Badge, Card, Field, Input, Mono, TableWrap, Td, Th, When } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { installedProducts } from "@/lib/configured-apps";
import { requireOwner } from "@/lib/session";
import { listSubscriptions, receivedLastDay, recentDeliveries } from "@/modules/suite-events/service";
import { eventSourceInstalled, eventSourceName, eventTypesFor, subscriptionTypesLabel } from "./labels";
import {
  createEventSubscriptionAction,
  deleteEventSubscriptionAction,
  setEventSubscriptionEnabledAction,
} from "../actions";

export const metadata = { title: "Events" };
export const dynamic = "force-dynamic";

/**
 * Where the suite's events go. Fennec, Arctic and Corsac push each event here from their own
 * outbox; this page lists the URLs that receive them, signed, and the log of every attempt.
 * Admin is never on a product's request path: a down router only delays delivery.
 *
 * Destinations and the log are the page; how an event is built and how many each product sent in a day sit under
 * closed sections, since they are read once, when a destination is set up.
 */
export default async function EventsPage() {
  await requireOwner();
  // Only the products this server has: an event to tick for each of those, and none for the rest.
  const installed = installedProducts();
  const [subs, log, received] = await Promise.all([
    listSubscriptions(db),
    recentDeliveries(db, 100),
    receivedLastDay(db).then((rows) => rows.filter((row) => eventSourceInstalled(row.product, installed))),
  ]);
  const types = eventTypesFor(installed);
  const receivedTotal = received.reduce((sum, row) => sum + row.count, 0);

  // Read once, when a destination is set up: how an event is built, and whether each product is sending.
  const reference: AccordionItem[] = [
    {
      value: "how",
      title: "How events are sent",
      content: (
        <>
          <p>A lead created, a deal moved, a meeting ended, a document signed: each goes as a signed POST to the destinations above.</p>
          <p className="mt-2">Events carry ids only. The assistant reads the record through its connection.</p>
          <p className="mt-2">A message that fails is tried again for about a day, then given up on.</p>
        </>
      ),
    },
  ];
  if (received.length > 0) {
    reference.push({
      value: "received",
      title: "Received in the last 24 hours",
      meta: receivedTotal === 0 ? "None in 24 hours" : `${receivedTotal.toLocaleString("en-GB")} from your products`,
      content: (
        <Facts
          items={received.map((r) => ({
            key: r.product,
            label: eventSourceName(r.product),
            value: r.count === 0 || !r.last ? "None in 24 hours" : `${r.count.toLocaleString("en-GB")}, the last at ${formatDateTime(r.last, { timeZone: "UTC" })} UTC`,
          }))}
        />
      ),
    });
  }

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Events" description="Tell another system when something happens in a product." back={{ href: "/assistants", label: "Assistants" }} />

      <Card
        title="Destinations"
        actions={
          <Dialog>
            <DialogTrigger className={buttonClass({ variant: "primary", size: "sm" })}>Add a destination</DialogTrigger>
            <DialogContent closeLabel="Close">
              <DialogTitle>Add a destination</DialogTitle>
              <DialogDescription>An address of yours that receives a message for each event you choose.</DialogDescription>
              <div className="mt-4">
                <ActionForm action={createEventSubscriptionAction} submitLabel="Add destination" tone="primary" className="space-y-4">
                  <Field label="Name">
                    <Input name="name" required maxLength={80} placeholder="sales agent" autoComplete="off" />
                  </Field>
                  <Field label="Web address to send to" hint="https only. Private and internal addresses are refused.">
                    <Input name="url" required type="url" placeholder="https://agent.example.com/codefox-events" autoComplete="off" />
                  </Field>
                  <Field label="Signing secret" hint="Optional, 16+ characters. Leave blank to generate one, shown once.">
                    <Input name="secret" maxLength={200} autoComplete="off" />
                  </Field>
                  <CheckboxGroup
                    name="types"
                    legend="Which events to send"
                    hint="Tick none to send them all."
                    options={types.map((t) => ({ value: t, label: SUITE_EVENT_CATALOGUE[t].describe, description: <Mono>{t}</Mono> }))}
                  />
                </ActionForm>
              </div>
            </DialogContent>
          </Dialog>
        }
      >
        {subs.length === 0 ? (
          <EmptyState bare>Nothing is sent yet. Add a destination to send events. They are kept for seven days.</EmptyState>
        ) : (
          <TableWrap stack>
            <THead>
              <Tr>
                <Th>Destination</Th>
                <Th>Sends</Th>
                <Th className="fit">State</Th>
                <Th className="fit" />
              </Tr>
            </THead>
            <TBody>
              {subs.map((s) => (
                <Tr key={s.id}>
                  <Td className="fx-cell-primary wrap-anywhere">
                    {s.name}
                    <Mono className="block">{s.url}</Mono>
                    {/* A suite product's own row (H11): its types follow what its admins switched on there, and it asks again within the hour if deleted. */}
                    {s.app && <span className="fx-hint block">Kept by its product. It returns if deleted.</span>}
                  </Td>
                  <Td className="wrap-anywhere">{s.types.length > 0 ? <Mono>{subscriptionTypesLabel(s)}</Mono> : subscriptionTypesLabel(s)}</Td>
                  <Td className="fit fx-cell-end">
                    <Badge dot tone={s.enabled ? "good" : "neutral"}>{s.enabled ? "Active" : "Paused"}</Badge>
                  </Td>
                  <Td className="fit text-right fx-cell-end">
                    <ConsoleRowActions label={`Actions for ${s.name}`} actions={actionsFor(s)} />
                  </Td>
                </Tr>
              ))}
            </TBody>
          </TableWrap>
        )}
      </Card>

      <Card title="Deliveries">
        {log.length === 0 ? (
          <EmptyState bare>Nothing has been delivered yet.</EmptyState>
        ) : (
          <TableWrap stack>
            <THead>
              <Tr>
                <Th>Event</Th>
                <Th>Destination</Th>
                <Th className="fit">Status</Th>
                <Th className="fit text-right">When</Th>
              </Tr>
            </THead>
            <TBody>
              {log.map((d) => {
                const detail = deliveryDetail(d);
                return (
                  <Tr key={d.id}>
                    <Td className="fx-cell-primary"><Mono>{d.type}</Mono></Td>
                    <Td>{d.subscriptionName}</Td>
                    <Td className="fit fx-cell-end">
                      <span className="flex flex-col gap-0.5">
                        <Badge dot tone={d.status === "delivered" ? "good" : d.status === "dead" ? "bad" : "warn"}>{deliveryWords(d)}</Badge>
                        {detail && <span className="fx-hint">{detail}</span>}
                      </span>
                    </Td>
                    <Td className="fit text-right"><When value={d.deliveredAt ?? d.createdAt} /></Td>
                  </Tr>
                );
              })}
            </TBody>
          </TableWrap>
        )}
      </Card>

      <Accordion type="multiple" items={reference} />
    </div>
  );
}

/** A destination's row menu: pause or resume it, or delete it and its log. */
function actionsFor(s: { id: string; name: string; enabled: boolean }): ConsoleRowAction[] {
  return [
    {
      label: s.enabled ? "Pause" : "Resume",
      action: setEventSubscriptionEnabledAction,
      fields: { subscriptionId: s.id, enabled: s.enabled ? "false" : "true" },
    },
    {
      label: "Delete",
      tone: "danger",
      action: deleteEventSubscriptionAction,
      fields: { subscriptionId: s.id },
      confirm: `Delete ${s.name}?\n\nNothing more is sent to its URL and its delivery log is dropped.`,
    },
  ];
}

type Delivery = Awaited<ReturnType<typeof recentDeliveries>>[number];

/** Where a delivery stands, in words: one still being tried is waiting for its first try or retrying after a failed one. */
function deliveryWords(d: Pick<Delivery, "status" | "attempts">): string {
  if (d.status === "delivered") return "Delivered";
  if (d.status === "dead") return "Gave up";
  return d.attempts > 0 ? "Retrying" : "Waiting";
}

/** What a delivery that did not go well says: how many tries it took and why the last one failed. Nothing for one that did. */
function deliveryDetail(d: Pick<Delivery, "status" | "attempts" | "lastError" | "lastStatus">): string {
  if (d.status === "delivered") return d.attempts > 1 ? `After ${d.attempts} tries` : "";
  const tries = d.attempts > 0 ? `${d.attempts} ${d.attempts === 1 ? "try" : "tries"}` : null;
  return [tries, d.lastError ?? (d.lastStatus ? `HTTP ${d.lastStatus}` : null)].filter(Boolean).join(", ");
}
