import { AlertCircle, CheckCircle2, FileSignature, Globe2, Mail, Phone, RadioTower } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui";
import { env, features } from "@/config/env";
import { SettingsSection } from "../components";

export async function Endpoints() {
  const t = await getTranslations("settings.webhooks");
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
    <SettingsSection id="addresses" title={t("inbound")} description={t("inboundSubtitle")} flush>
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
  );
}
