import { Suspense } from "react";
import { Cable, CloudOff, LogIn, Plug, PlugZap, RefreshCw, Search, Sparkles } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { env, features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { connectionStatus, type GoogleConnectionInfo } from "@/modules/integrations/google/connection";
import { connectionStatus as microsoftStatus } from "@/modules/integrations/microsoft/connection";
import { MOCK_SELF_EMAIL } from "@/modules/integrations/google/mock";
import { getAccountUsage } from "@/modules/integrations/lusha/client";
import { renameLead } from "@/modules/leads/noun";
import { settingsInAdmin } from "@/modules/access/in-admin";
import { serverSetupUrl } from "@/modules/access/workspace-profile";
import { googleSettingsRow, isServerFact, listIntegrations, NOT_IN_THE_SUITE } from "@/modules/settings/integrations";
import { getSettings } from "@/modules/settings/registry";
import { Badge, timeAgo } from "@/components/ui";
import { buttonClass } from "@brand/react/controls";
import { Skeleton } from "@brand/react/Skeleton";
import { ServerSetupPointer, SettingsPageHeader, SettingsRow, SettingsSection, SettingsStack } from "../components";
import { GoogleConnectCard } from "./google-connect";
import { MicrosoftConnectCard } from "./microsoft-connect";
import { LinkedinCaptureCard } from "./linkedin-capture-card";
import { LINKEDIN_CAPTURE } from "@/modules/integrations/linkedin-capture";
import { LushaCreditMeter } from "./lusha-credit-meter";
import { OutboundPostFormatsSetting } from "../../card-setting";

export const dynamic = "force-dynamic";

/**
 * Lusha is the only thing on this page that leaves the box, so awaiting it
 * inline held the whole settings page hostage — the Google connection card
 * included — for as long as Lusha took to answer. Streamed on its own instead.
 */
/** The meter's own shape, so the card does not resize when the number lands. */
function CreditMeterSkeleton() {
  return (
    <div className="py-4">
      <div className="flex items-center justify-between">
        <Skeleton width={64} height={16} />
        <Skeleton width={96} height={16} />
      </div>
      <Skeleton height={8} pill style={{ marginTop: 12 }} />
    </div>
  );
}

/** How a connected mailbox's background sync is doing: the same row for Google and Microsoft 365. */
function SyncStatusRow({
  status,
  t,
}: {
  status: GoogleConnectionInfo;
  t: Awaited<ReturnType<typeof getTranslations<"google">>>;
}) {
  return (
    <SettingsRow
      icon={RefreshCw}
      title={t("syncStatusTitle")}
      description={
        status.autoSyncNote
          ? status.autoSyncNote
          : status.backfillCursor !== null
            ? t("syncBackfilling", { chunk: status.backfillCursor })
            : status.autoSyncAt
              ? t("syncCaughtUp", { when: timeAgo(status.autoSyncAt) })
              : t("syncNotYetRun")
      }
      status={
        status.autoSyncNote ? (
          <Badge tone="serious">{t("syncFailing")}</Badge>
        ) : status.backfillCursor !== null ? (
          <Badge tone="warning">{t("syncBackfillBadge")}</Badge>
        ) : status.autoSyncAt ? (
          <Badge tone="good">{t("syncOkBadge")}</Badge>
        ) : (
          <Badge tone="neutral">{t("syncNotYetBadge")}</Badge>
        )
      }
    />
  );
}

async function LushaCredits() {
  const usage = await getAccountUsage();
  return usage ? <LushaCreditMeter usage={usage} /> : null;
}

export default async function IntegrationsSettingsPage() {
  const user = await requireUser();
  const [t, tm, tp, tl, { leadNoun, outboundAgentPostFormats }] = await Promise.all([
    getTranslations("google"),
    getTranslations("microsoft"),
    getTranslations("settings.pages"),
    getTranslations("lusha"),
    getSettings(db),
  ]);
  const provider = env().GOOGLE_PROVIDER;
  const googleRow = googleSettingsRow();
  const lushaEnabled = features.lusha();
  const enabled = features.google();
  const status =
    enabled && provider === "google"
      ? await connectionStatus(db, user.id)
      : {
          connected: provider === "mock",
          accountEmail: provider === "mock" ? `${MOCK_SELF_EMAIL} (mock)` : null,
          autoSyncAt: null,
          autoSyncNote: null,
          backfillCursor: null,
        };

  const msProvider = env().MICROSOFT_PROVIDER;
  const msStatus: GoogleConnectionInfo =
    features.microsoft() && msProvider === "microsoft"
      ? await microsoftStatus(db, user.id)
      : {
          connected: msProvider === "mock",
          accountEmail: msProvider === "mock" ? `${MOCK_SELF_EMAIL} (mock)` : null,
          autoSyncAt: null,
          autoSyncNote: null,
          backfillCursor: null,
        };

  // Connected to Codefox Admin, sign-in, AI, mail and the links between products are the server's, set up once for
  // every product and shown there: one pointer stands for their rows (a setting has one home), and the list keeps
  // Fennec's own integrations. Null on a Fennec running alone, which lists every row as before.
  const setupUrl = serverSetupUrl();
  // Admin's Connections holds the Google and Microsoft clients for every product: a row that is off says so and
  // links there, rather than naming variables a customer never edits (soft-launch test).
  const connectionsUrl = setupUrl ? new URL("/server/connections", setupUrl).href : null;
  const openConnections = connectionsUrl ? (
    <a className={buttonClass({ size: "sm" })} href={connectionsUrl} target="_blank" rel="noreferrer">{t("openConnections")}</a>
  ) : undefined;
  // By what each is for, a Codefox suite product first within it (listIntegrations). A row for a product outside
  // the suite shows only where it is already on.
  const others = listIntegrations().filter(
    (i) => i.id !== "google" && i.id !== "microsoft" && i.id !== "lusha" && !(setupUrl && isServerFact(i.id)) && (i.configured || !NOT_IN_THE_SUITE.has(i.id)),
  );
  const connected = others.filter((i) => i.configured).length;
  const byCapability = Map.groupBy(others, (i) => i.capability);
  // How the agent's Slack posts begin is a manager's pencil on the agent's row of Settings, People. While Codefox
  // Admin manages people there is no roster here, so the Slack row below carries it instead.
  const agentPostsHere = settingsInAdmin().people !== null;

  return (
    <div>
      <SettingsPageHeader
        icon={Cable}
        title={tp("integrationsTitle")}
        description={tp("integrationsDescription")}
      />

      <SettingsStack>
      <SettingsSection title={t("title")} description={t("subtitle")}>
        <div className="divide-y divide-border/60">
        {googleRow === "off" || provider === "off" ? (
          <SettingsRow icon={CloudOff} title={t("title")} description={connectionsUrl ? t("providerOff") : t("providerOffAlone")} actions={openConnections} />
        ) : googleRow === "signInOnly" ? (
          // Not the Connect card: its button would only be refused.
          <SettingsRow icon={LogIn} title={t("title")} description={t("signInOnly")} />
        ) : (
          <GoogleConnectCard
            provider={provider}
            connected={status.connected}
            accountEmail={status.accountEmail}
          />
        )}
        {status.connected && provider === "google" ? <SyncStatusRow status={status} t={t} /> : null}
        </div>
      </SettingsSection>

      {/* Microsoft 365 beside Google (FNC-530): a team picks either, or both. */}
      <SettingsSection title={tm("title")} description={tm("subtitle")}>
        <div className="divide-y divide-border/60">
        {msProvider === "off" || !features.microsoft() ? (
          <SettingsRow icon={CloudOff} title={tm("title")} description={connectionsUrl ? tm("providerOff") : tm("providerOffAlone")} actions={openConnections} />
        ) : (
          <MicrosoftConnectCard
            provider={msProvider}
            connected={msStatus.connected}
            accountEmail={msStatus.accountEmail}
          />
        )}
        {msStatus.connected && msProvider === "microsoft" ? <SyncStatusRow status={msStatus} t={t} /> : null}
        </div>
      </SettingsSection>

      <SettingsSection title={tl("title")} description={tl("subtitle")}>
        <div className="divide-y divide-border/60">
        <SettingsRow
          icon={Sparkles}
          title={tl("rowTitle")}
          description={lushaEnabled ? tl("rowDescription") : tl("notConfiguredHint")}
          status={
            lushaEnabled ? (
              <Badge tone="good">{tl("connected")}</Badge>
            ) : (
              <Badge tone="neutral">{tl("notConfigured")}</Badge>
            )
          }
        />
        {lushaEnabled ? (
          <Suspense fallback={<CreditMeterSkeleton />}>
            <LushaCredits />
          </Suspense>
        ) : null}
        {lushaEnabled ? (
          <SettingsRow
            icon={Search}
            title={tl("prospectRowTitle")}
            description={tl("prospectRowDescription")}
          />
        ) : null}
        {LINKEDIN_CAPTURE ? <LinkedinCaptureCard lushaEnabled={lushaEnabled} /> : null}
        </div>
      </SettingsSection>

      {/* Everything else this instance knows how to be plugged into.
          `listIntegrations()` is what `describe_instance` answers an agent with,
          and this is the same answer for the person who has to edit the file:
          what is on, what is off, and the exact variables that change it. The
          two sections above stay because they are the two an operator *does*
          something with in a browser (an OAuth consent, a credit meter); the
          rest are environment facts, and the useful thing to do with a fact is
          show it. The person reads it in this instance's word for a lead; the
          agent keeps the API's. */}
      <SettingsSection
        title="Everything else"
        description="What else this instance is plugged into, and the settings that switch each on."
        help={
          setupUrl
            ? "These are Fennec's settings on the server: set them on Fennec's page under Admin's Server › Products, then restart Fennec there. The settings named are the whole list; an integration is on when all of them are set, unless its sentence names what keeps it off."
            : "These are credentials and origins, so they live in the environment file on the box and change with a restart, not here. The variables are the whole list; an integration is on when all of them are set, unless its sentence names what keeps it off."
        }
        actions={
          <Badge tone={connected > 0 ? "good" : "neutral"}>
            {connected} of {others.length} connected
          </Badge>
        }
      >
        {setupUrl ? <ServerSetupPointer url={setupUrl} /> : null}
        {[...byCapability].map(([capability, rows]) => (
        <div key={capability}>
        <h4 className="pt-3 text-xs font-medium tracking-wide text-muted-foreground uppercase">{renameLead(capability, leadNoun)}</h4>
        <div className="divide-y divide-border/60">
          {rows.map((integration) => (
            <SettingsRow
              key={integration.id}
              icon={integration.configured ? PlugZap : Plug}
              title={renameLead(integration.label, leadNoun)}
              description={
                <>
                  {renameLead(integration.enables, leadNoun)}
                  {integration.alternative ? <span className="mt-1 block">{integration.alternative}</span> : null}
                </>
              }
              status={
                <span className="flex flex-wrap items-center gap-1.5">
                  {integration.suite ? <Badge tone="outline">Foxden</Badge> : null}
                  {integration.configured ? <Badge tone="good">On</Badge> : <Badge tone="neutral">Off</Badge>}
                </span>
              }
              actions={
                integration.configured ? (
                  integration.id === "outbound_agents" && agentPostsHere ? <OutboundPostFormatsSetting formats={outboundAgentPostFormats} /> : null
                ) : (
                  // The variables are the copy-pasteable part, and inlining them
                  // into the sentence made them the hardest thing on the row to
                  // pick out.
                  <div className="flex flex-wrap gap-1.5">
                    {integration.variables.map((variable) => (
                      <code
                        key={variable}
                        className="rounded-md border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
                      >
                        {variable}
                      </code>
                    ))}
                  </div>
                )
              }
            />
          ))}
        </div>
        </div>
        ))}
      </SettingsSection>
      </SettingsStack>
    </div>
  );
}
