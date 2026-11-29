"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Activity, Webhook } from "lucide-react";
import type { webhookDeliveries } from "@/db/schema";
import { Badge, cx, Table, Td, Th, formatDateTime } from "@/components/ui";
import { Dialog } from "@brand/react/Dialog";
import { ModalContent } from "@/components/modal";
import { EmptyState } from "@brand/react/feedback";
import {
  webhookKeyLabel,
  webhookPayloadForDisplay,
  webhookSourceLabel,
} from "@/lib/arctic-display";

type Delivery = typeof webhookDeliveries.$inferSelect;

function statusTone(status: Delivery["status"]) {
  return status === "processed" ? "good" : status === "failed" ? "serious" : "neutral";
}

/**
 * Recent webhook deliveries, each row/card clickable to open a detail modal
 * that exposes the full row — including the jsonb payload — for debugging.
 * Payload is already fetched by the page, so this is a pure client view.
 */
export function WebhookDeliveries({
  deliveries,
  locale,
}: {
  deliveries: Delivery[];
  locale: string;
}) {
  const t = useTranslations("settings.webhooks");
  const [selected, setSelected] = useState<Delivery | null>(null);

  if (deliveries.length === 0) {
    return (
      <div className="px-5 pb-5">
        <EmptyState icon={Activity} title={t("noDeliveries")} />
      </div>
    );
  }

  const open = (d: Delivery) => (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setSelected(d);
    }
  };

  return (
    <>
      <Table className="fx-table-stack table-fixed">
        <thead>
          <tr>
            <Th>{t("table.source")}</Th>
            <Th className="w-[14%]">{t("table.status")}</Th>
            <Th className="w-[20%]">{t("table.received")}</Th>
            <Th className="fx-col-secondary w-[30%]">{t("table.error")}</Th>
          </tr>
        </thead>
        <tbody>
          {deliveries.map((d) => (
            <tr
              key={d.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelected(d)}
              onKeyDown={open(d)}
              className="cursor-pointer transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))] focus-visible:bg-[var(--fx-accent-soft)] focus-visible:outline-none"
            >
              <Td className="fx-cell-primary">
                <span className="block truncate font-medium text-foreground capitalize">{webhookSourceLabel(d.source)}</span>
                <code className="fx-cell-sub font-mono" title={webhookKeyLabel(d.idempotencyKey)}>
                  {webhookKeyLabel(d.idempotencyKey)}
                </code>
              </Td>
              <Td className="fx-cell-end">
                <Badge tone={statusTone(d.status)} className="fx-chip-dot">{d.status}</Badge>
              </Td>
              <Td className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {formatDateTime(d.receivedAt, locale)}
              </Td>
              {/* A skipped delivery's reason is a decision, not a failure — say
                  it in the table's own voice rather than in red. */}
              <Td className={cx("fx-col-secondary truncate text-xs", d.status === "skipped" ? "text-muted-foreground" : "text-danger-600")}>
                {d.error ?? ""}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>

      {selected ? (
        <DeliveryModal delivery={selected} locale={locale} onClose={() => setSelected(null)} />
      ) : null}
    </>
  );
}

function DeliveryModal({
  delivery,
  locale,
  onClose,
}: {
  delivery: Delivery;
  locale: string;
  onClose: () => void;
}) {
  const t = useTranslations("settings.webhooks");

  return (
    <Dialog open onClose={onClose}>
      <ModalContent
        size="lg"
        record={null}
        icon={<Webhook aria-hidden />}
        title={<span className="capitalize">{webhookSourceLabel(delivery.source)}</span>}
        description={webhookKeyLabel(delivery.idempotencyKey)}
      >
        <div className="space-y-4">
          <dl className="grid grid-cols-3 gap-3 text-xs">
            <div>
              <dt className="text-muted-foreground">{t("table.status")}</dt>
              <dd className="mt-1">
                <Badge tone={statusTone(delivery.status)} className="fx-chip-dot">{delivery.status}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("table.received")}</dt>
              <dd className="mt-1 text-foreground">{formatDateTime(delivery.receivedAt, locale)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Processed</dt>
              <dd className="mt-1 text-foreground">{formatDateTime(delivery.processedAt, locale)}</dd>
            </div>
          </dl>

          {delivery.error ? (
            <div>
              <div className="mb-1 text-xs font-medium text-muted-foreground">{t("table.error")}</div>
              <p className="rounded-lg border border-border border-l-2 border-l-[var(--fx-danger)] px-3 py-2 text-xs break-words text-foreground">
                {delivery.error}
              </p>
            </div>
          ) : null}

          <div>
            <div className="mb-1 text-xs font-medium text-muted-foreground">Payload</div>
            <pre className="max-h-[45vh] overflow-auto rounded-lg border border-border bg-secondary/30 p-3 font-mono text-xs leading-relaxed text-foreground">
              {JSON.stringify(webhookPayloadForDisplay(delivery.payload), null, 2)}
            </pre>
          </div>
        </div>
      </ModalContent>
    </Dialog>
  );
}
