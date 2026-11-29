import { getLocale, getTranslations } from "next-intl/server";
import {
  AlertCircle,
  CheckCircle2,
  FileSignature,
  Globe2,
  Mail,
  Phone,
  RadioTower,
  Webhook,
} from "lucide-react";
import { db } from "@/db/client";
import { env, features } from "@/config/env";
import { requireAdmin } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { listWebhookDeliveries } from "@/modules/webhooks/deliveries";
import { webhookSourceLabel } from "@/lib/arctic-display";
import { Badge, LinkButton, Pager } from "@/components/ui";
import { FluidColumns } from "@brand/react/FluidCharts";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { EmptyState } from "@brand/react/feedback";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { WebhookDeliveries } from "./webhook-deliveries";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

/** The three outcomes worth charting. `pending` is a row in flight, not news. */
const OUTCOMES = [
  { key: "processed", tone: "success" },
  { key: "skipped", tone: "neutral" },
  { key: "failed", tone: "danger" },
] as const;

const STATUSES = ["pending", "processed", "skipped", "failed"] as const;

function isStatus(v: unknown): v is (typeof STATUSES)[number] {
  return typeof v === "string" && (STATUSES as readonly string[]).includes(v);
}

export default async function WebhooksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const page = pageParam(params.page);
  const status = isStatus(params.status) ? params.status : undefined;
  const source = typeof params.source === "string" && params.source ? params.source : undefined;
  const filtered = Boolean(status || source);

  const [, t, tp, locale, listed] = await Promise.all([
    // Admins only, like Jobs and Audit: the stored bodies carry people's
    // details and Corsac's verify links, each of which downloads a signed PDF
    // with no sign-in, and nothing here is a member's to set up or fix.
    requireAdmin(),
    getTranslations("settings.webhooks"),
    getTranslations("settings.pages"),
    getLocale(),
    listWebhookDeliveries(db, { status, source, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
  ]);
  const { rows: deliveries, sources: sourceNames, week: recent } = listed;
  const sources = sourceNames.map((name) => ({ source: name }));

  const total = listed.total;

  // One column group per source that saw traffic this week, bars for the three
  // outcomes. A source that has been quiet gets no column rather than a row of
  // zeroes pretending it reported in.
  const weekBySource = new Map<string, Map<string, number>>();
  for (const row of recent) {
    const bucket = weekBySource.get(row.source) ?? new Map<string, number>();
    bucket.set(row.status, row.n);
    weekBySource.set(row.source, bucket);
  }
  const weekGroups = [...weekBySource.entries()]
    .map(([src, bucket]) => ({
      label: webhookSourceLabel(src),
      bars: OUTCOMES.map((o) => ({ key: o.key, value: bucket.get(o.key) ?? 0, tone: o.tone })),
    }))
    .sort((a, b) => b.bars.reduce((n, x) => n + x.value, 0) - a.bars.reduce((n, x) => n + x.value, 0));

  // A source whose whole week is `pending` yields one group of three zero bars:
  // `Columns` draws nothing on a zero ceiling, which would leave the bordered
  // box above the table empty. Gate on real traffic, not on the group count.
  const weekTotal = weekGroups.reduce((n, g) => n + g.bars.reduce((m, b) => m + b.value, 0), 0);

  const origin = env().APP_ORIGIN;

  const endpoints = [
    {
      source: "website",
      url: `${origin}/api/webhooks/website`,
      configured: features.websiteWebhook(),
      envVar: "WEBSITE_WEBHOOK_SECRET",
      icon: Globe2,
      note: "POST from your website's contact form. Header: X-Codefox-Signature: sha256=<hex HMAC of raw body>. Identical bodies are de-duplicated (the body hash is the idempotency key).",
    },
    {
      source: "Arctic",
      url: `${origin}/api/webhooks/arctic`,
      configured: features.arcticWebhook(),
      envVar: "ARCTIC_WEBHOOK_SECRET",
      icon: RadioTower,
      note: "POST from Arctic's CRM notifier when a meeting finishes. Header: X-Codefox-Signature: sha256=<hex HMAC of raw body>. Meeting id is the idempotency key.",
    },
    {
      source: "Corsac",
      url: `${origin}/api/webhooks/corsac`,
      configured: features.corsac(),
      envVar: "CORSAC_WEBHOOK_SECRET",
      icon: FileSignature,
      note: "The suite rail: Corsac posts document.completed here once a document is sealed. Header: X-Codefox-Signature: sha256=<hex HMAC of raw body>, signed with the pair secret. The document id is the idempotency key.",
    },
    {
      source: "Corsac activity",
      url: `${origin}/api/webhooks/corsac/activity`,
      configured: features.corsacActivity(),
      envVar: "CORSAC_ACTIVITY_WEBHOOK_SECRET",
      icon: FileSignature,
      note: "Corsac's public webhook, registered in Corsac (Settings → Webhooks) and subscribed to recipient.viewed, recipient.signed and document.sent: a signer opening a document, signing it, and a document going out, so an agreement Fennec drew and somebody sent from inside Corsac is recorded as sent at once. Header: X-Corsac-Signature: sha256=<hex HMAC of raw body>, signed with the whsec_ secret Corsac shows once at registration. Document + recipient is the idempotency key; test documents are ignored.",
    },
    {
      source: "cloudtalk",
      url: `${origin}/api/webhooks/cloudtalk`,
      configured: features.cloudtalkWebhook(),
      envVar: "CLOUDTALK_WEBHOOK_TOKEN",
      icon: Phone,
      note: "POST from CloudTalk's \"call ended\" event (one delivery per call). Accepts CloudTalk's call-ended payload as-is (call_id, external_number, direction, started_at, talking_time, dialer_data.disposition, note, recording_url). We transcribe recording_url ourselves: no CloudTalk transcript needed. Header: X-CloudTalk-Token: <static shared token> (an auth token, not an HMAC signature). CloudTalk call id is the idempotency key. To change the token without losing a call, keep the old one in CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS until CloudTalk sends the new one.",
    },
    {
      source: "resend",
      url: `${origin}/api/webhooks/resend`,
      configured: Boolean(env().RESEND_WEBHOOK_SECRET),
      envVar: "RESEND_WEBHOOK_SECRET",
      icon: Mail,
      note: "Svix-signed delivery events (delivered/opened/clicked/bounced) from the Resend dashboard.",
    },
  ];

  return (
    <div>
      <SettingsPageHeader
        icon={Webhook}
        title={tp("webhooksTitle")}
        description={tp("webhooksDescription")}
      />

      <SettingsStack>
        <SettingsSection title={t("inbound")} description={t("inboundSubtitle")} flush>
          <ul className="divide-y divide-border/60">
            {endpoints.map((ep) => {
              const EndpointIcon = ep.icon;
              return (
                <li key={ep.source} className="flex items-start gap-3 px-5 py-4">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
                    <EndpointIcon className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground capitalize">{ep.source}</span>
                      {ep.configured ? (
                        <Badge tone="good">
                          <CheckCircle2 className="size-3" />
                          {t("secretConfigured")}
                        </Badge>
                      ) : (
                        <Badge tone="warning" className="max-sm:h-auto max-sm:whitespace-normal">
                          <AlertCircle className="size-3" />
                          {t("secretUnset", { envVar: ep.envVar })}
                        </Badge>
                      )}
                    </div>
                    <code className="mt-2 block overflow-x-auto rounded-md border border-border bg-secondary/40 px-2.5 py-1.5 font-mono text-xs whitespace-nowrap text-muted-foreground">
                      {ep.url}
                    </code>
                    <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{ep.note}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </SettingsSection>

        <SettingsSection
          title={t("recent")}
          description="Every delivery this instance has taken, newest first. Open one to read what arrived."
          flush
        >
          {weekTotal > 0 ? (
            <div className="border-b border-border/60 px-5 py-4">
              <p className="mb-3 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">The last seven days, all outcomes</p>
              <FluidColumns
                groups={weekGroups}
                legend={OUTCOMES.map((o) => ({ key: o.key, label: o.key, tone: o.tone }))}
                format={(v) => String(v)}
                integer
                label="Deliveries by source over the last seven days"
              />
            </div>
          ) : null}

          <div className="px-5 pt-4">
            <ListFilterBar
              summary={filtered ? `${total} matching ${total === 1 ? "delivery" : "deliveries"}` : null}
            >
              <FilterMenu
                submitOnChange
                clearLabel="Clear filters"
                defaultValue={{ source: source ?? "", status: status ?? "" }}
                facets={[
                  {
                    name: "source",
                    label: "Source",
                    anyLabel: "All sources",
                    options: sources.map((s) => ({ value: s.source, label: webhookSourceLabel(s.source) })),
                  },
                  { name: "status", label: "Status", anyLabel: "All statuses", options: STATUSES },
                ]}
              />
            </ListFilterBar>
          </div>

          {deliveries.length === 0 && filtered ? (
            <div className="px-5 pb-5">
              <EmptyState
                filtered
                title="No deliveries match"
                hint="Nothing from that source with that outcome."
                action={
                  <LinkButton href="/settings/webhooks" size="sm">
                    Show all deliveries
                  </LinkButton>
                }
              />
            </div>
          ) : (
            <WebhookDeliveries deliveries={deliveries} locale={locale} />
          )}

          <div className="border-t border-border/60 px-5 py-3 empty:hidden">
            <Pager
              path="/settings/webhooks"
              param="page"
              page={page}
              pageSize={PAGE_SIZE}
              total={total}
              shown={deliveries.length}
            />
          </div>
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
