import type { Metadata } from "next";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { formatDateTime } from "@codefox/shared/format";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { apiKeys, users } from "@/lib/db/schema";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, SectionHead } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { ApiKeysPanel } from "@/packages/brand/react/ApiKeysPanel";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { WebhooksPanel } from "@/packages/brand/react/WebhooksPanel";
import { playgroundOn } from "@/lib/playground";
import { getInstanceSettings } from "@/lib/settings";
import { webhookEventLabel } from "@/lib/webhooks/labels";
import { lastDeliveries, listWebhooks, WEBHOOK_EVENTS } from "@/lib/webhooks/service";
import CreateApiKeyForm from "./CreateApiKeyForm";
import CreateWebhookForm from "./CreateWebhookForm";
import EmbedOriginsForm from "./EmbedOriginsForm";
import AgentKeyForm from "../people/AgentKeyForm";
import { deleteWebhookAction, revokeApiKeyAction, rotateWebhookSecretAction, setWebhookEnabledAction } from "../actions";
import s from "../settings.module.css";

export const metadata: Metadata = { title: "API and webhooks" };
export const dynamic = "force-dynamic";


function answered(d: { statusCode: number | null; responseSnippet: string | null; createdAt: Date } | undefined): string {
  if (!d) return "Nothing sent yet";
  const when = formatDateTime(d.createdAt);
  if (d.statusCode !== null && d.statusCode >= 200 && d.statusCode < 300) return `Last delivered ${when}`;
  const said = d.responseSnippet ? `: ${d.responseSnippet.slice(0, 120)}` : "";
  return d.statusCode === null ? `No answer ${when}${said}` : `Refused with ${d.statusCode} ${when}${said}`;
}

export default async function SettingsApiKeysPage() {
  await requireAdminPageUser();

  // Only what the table renders — the digest never leaves the database.
  const keys = await db
    .select({
      id: apiKeys.id,
      label: apiKeys.label,
      scope: apiKeys.scope,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      expiresAt: apiKeys.expiresAt,
      owner: users.name,
      ownerEmail: users.email,
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.createdBy))
    .where(isNull(apiKeys.revokedAt))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));

  // Agents come from Codefox Admin and never sign in, so somebody who manages Corsac makes their keys here.
  const agents = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.kind, "agent"), isNull(users.deactivatedAt)))
    .orderBy(asc(users.createdAt));

  // The playground calls out to nobody and nobody may frame it.
  const playground = playgroundOn();
  // Never spread a webhook row into the client tree: it carries the encrypted secret.
  const hooks = playground ? [] : await listWebhooks(db);
  const last = await lastDeliveries(db, hooks.map((h) => h.id));
  const { embedAllowedOrigins } = await getInstanceSettings(db);
  const pinnedByEnv = Boolean(env().EMBED_ALLOWED_ORIGINS);

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader title="API and webhooks" />
      </HeadBand>

      <div className={s.body}>
        <section className={s.list}>
          <SectionHead title="Keys" count={keys.length} aside="A revoked key stops working at once and cannot be turned back on." />
          <ApiKeysPanel
            caption="API keys"
            scopes
            expiry
            revoke={revokeApiKeyAction}
            empty={{ title: "No keys yet", hint: "Create one below to call the API as this instance." }}
            keys={keys.map((k) => ({
              id: k.id,
              label: k.label,
              sub: k.owner || k.ownerEmail ? `For ${k.owner || k.ownerEmail}` : undefined,
              scope: k.scope === "read" ? "Read-only" : "Full access",
              createdAt: k.createdAt,
              lastUsedAt: k.lastUsedAt,
              expiresAt: k.expiresAt,
            }))}
          />
        </section>

        <SettingsSection title="Create a key" description="The key is shown once, here, when it is made.">
          <CreateApiKeyForm />
        </SettingsSection>

        {agents.length > 0 && (
          <details className={s.fold}>
            <summary>Make a key for an agent instead</summary>
            <SettingsSection
              title="Keys for agents"
              description="A key acts as the agent: it reaches the agent's own documents and the templates shared with the whole organization, and it stops while the agent is switched off."
            >
              <AgentKeyForm agents={agents} />
            </SettingsSection>
          </details>
        )}

        {playground ? (
          <ReadOnlyNote data-testid="webhooks-playground">Webhooks and embedding are switched off in the playground.</ReadOnlyNote>
        ) : (
          <>
            <section className={s.list}>
              <SectionHead title="Webhooks" count={hooks.length} aside="A paused endpoint is skipped, and nothing queues for it." />
              <WebhooksPanel
                caption="Webhook endpoints"
                setEnabled={setWebhookEnabledAction}
                rotate={rotateWebhookSecretAction}
                remove={deleteWebhookAction}
                empty={{
                  title: "No endpoints yet",
                  hint: "Register one below and Corsac will tell it when a document is sent, signed or sealed.",
                }}
                endpoints={hooks.map((h) => ({
                  id: h.id,
                  url: h.url,
                  events: (
                    <span title={h.events.join(", ")}>
                      {h.events.map(webhookEventLabel).join(", ")} · {answered(last.get(h.id))}
                    </span>
                  ),
                  enabled: h.enabled,
                  createdAt: h.createdAt,
                }))}
              />
            </section>

            <SettingsSection title="Register an endpoint" description="Choose the events it is sent; you can pause or delete it later.">
              <CreateWebhookForm events={[...WEBHOOK_EVENTS]} />
            </SettingsSection>

            <SettingsSection
              title="Embedding the signing page"
              description="Websites allowed to show the signing page inside their own app."
            >
              {pinnedByEnv ? (
                <ReadOnlyNote data-testid="embed-read-only">
                  Set by this instance&rsquo;s configuration, which overrides this list. Whoever runs Corsac changes it there.
                </ReadOnlyNote>
              ) : (
                <EmbedOriginsForm value={embedAllowedOrigins} />
              )}
            </SettingsSection>
          </>
        )}
      </div>
    </>
  );
}
