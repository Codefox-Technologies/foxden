import { NetworkMark, NetworkMarks } from "@/components/moments/NetworkMarks";
import { Chip } from "@/packages/brand/react/controls";
import { CopyField } from "@/packages/brand/react/copy";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { ServiceName } from "@/components/settings/ServiceName";
import { Accordion } from "@/packages/brand/react/Navigation";
import { getDb } from "@/lib/db/client";
import { APP_SLOTS, appState, type AppState } from "@/lib/social/clients";
import { callbackUrl } from "@/lib/social/connect";
import { chooseServiceAction, checkSocialClientAction, clearSocialClientAction, saveSocialClientAction } from "./posting-actions";
import { AppForm } from "./AppForm";
import { CheckKey, ServiceForm } from "./ServiceForm";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { NETWORKS } from "@/lib/social/networks";
import { serviceState } from "@/lib/social/service-accounts";
import { PRACTICE_SERVICE_OFF } from "@/lib/social/routes/practice-service";
import { PRACTICE_SERVICE_LINE } from "@/lib/social/words";
import { networksOf, reachOf, reachWords, SERVICE_IDS, SERVICES, type ServiceId } from "@/lib/social/services";
import { Link } from "@/packages/brand/react/Link";

import { instagramCannotReach } from "@/lib/social/reach";

import { Alert } from "@/packages/brand/react/Notice";

const STATE = {
  not_set: { label: "Not set", tone: "neutral" },
  unchecked: { label: "Set, not checked", tone: "info" },
  works: { label: "Works", tone: "success" },
  refused: { label: "Refused", tone: "danger" },
} as const;

function StateLine({ state }: { state: AppState }) {
  const copy = STATE[state.state];
  return (
    <span className="growth-actions">
      <Chip size="sm" tone={copy.tone}>
        {copy.label}
      </Chip>
      {state.state === "refused" && state.detail ? <span>{state.detail}</span> : null}
      {state.checkedAt ? (
        <span className="growth-muted">
          Checked <LocalTime at={state.checkedAt} format="relative" />
        </span>
      ) : null}
    </span>
  );
}

/** Each secret is typed here and never shown again; no tool carries one. */
export async function PostingService() {
  const db = getDb();
  const [profiles, pages, meta, services, unreachable] = await Promise.all([appState(db, APP_SLOTS.linkedinProfiles), appState(db, APP_SLOTS.linkedinPages), appState(db, APP_SLOTS.meta), serviceState(db), instagramCannotReach()]);
  const actions = { save: saveSocialClientAction, check: checkSocialClientAction, clear: clearSocialClientAction };
  const open = services.chosen ?? SERVICE_IDS[0]!;
  const folded = SERVICE_IDS.filter((id) => id !== open);
  return (
    <>
      <SettingsSection id="posting" title="Posting service" description="One service reaches every network that needs an approval, with its own approved apps: sign up there, connect the company's accounts on its pages, and paste its key here. Nobody applies to any network. The company uses one service at a time.">
        <div className="growth-stack">
          <SettingItems label="Posting service">
            <SettingItem
              title={
                <span className="growth-net-title">
                  <ServiceName service={open}>{SERVICES[open].name}</ServiceName>
                  {services.chosen ? (
                    <Chip size="sm" tone="accent">
                      Chosen
                    </Chip>
                  ) : (
                    <Chip size="sm" tone="quiet">
                      Offered first
                    </Chip>
                  )}
                </span>
              }
              sub={SERVICES[open].price}
              aside={services.chosen ? <StateLine state={services.app} /> : null}
              actions={services.chosen && services.app.set ? <CheckKey slot="service" check={checkSocialClientAction} /> : null}
            >
              <ServiceBody id={open} services={services} />
            </SettingItem>
          </SettingItems>
          <Accordion
            flush
            items={folded.map((id) => ({
              value: id,
              title: <ServiceName service={id}>{services.chosen ? `Switch to ${SERVICES[id].name}` : SERVICES[id].name}</ServiceName>,
              meta: SERVICES[id].summary,
              content: (
                <div className="growth-stack">
                  <p className="growth-record-sentence growth-muted">{SERVICES[id].price}</p>
                  <ServiceBody id={id} services={services} />
                </div>
              ),
            }))}
          />
        </div>
      </SettingsSection>
      <SettingsSection title="Your own LinkedIn or Meta apps (optional)" description="A posting service needs none of this. A company with its own approved LinkedIn or Meta app can post through it directly instead.">
        <Accordion
          flush
          type="multiple"
          items={[
            {
              value: "linkedin-profiles",
              title: <span className="growth-net-title"><NetworkMark channel="linkedin" size="md" />LinkedIn, profiles</span>,
              meta: <StateLine state={profiles} />,
              content: (
                <div className="growth-stack">
                  <p className="growth-muted">A LinkedIn app with the products Share on LinkedIn and Sign In with LinkedIn using OpenID Connect.</p>
                  <CopyField label="Redirect address to add to the app, under Auth" value={callbackUrl("linkedin")} />
                  <AppForm slot="linkedinProfiles" state={profiles} idLabel="Client ID" secretLabel="Client secret" {...actions} />
                </div>
              ),
            },
            {
              value: "linkedin-pages",
              title: <span className="growth-net-title"><NetworkMark channel="linkedin" size="md" />LinkedIn, company pages</span>,
              meta: <StateLine state={pages} />,
              content: (
                <div className="growth-stack">
                  <p className="growth-muted">A second LinkedIn app carrying the Community Management API alone (LinkedIn allows no other product beside it).</p>
                  <p className="growth-muted">LinkedIn reviews this app twice: first to let you build with it, with a small daily allowance of calls (500 for the app, 100 for each person), then, from a screencast, for everyday use. Posts reach your pages from the first approval. Both LinkedIn apps use the same redirect address.</p>
                  <CopyField label="Redirect address" value={callbackUrl("linkedin")} />
                  <AppForm slot="linkedinPages" state={pages} idLabel="Client ID" secretLabel="Client secret" {...actions} />
                </div>
              ),
            },
            {
              value: "meta",
              title: <span className="growth-net-title"><NetworkMarks channels={["facebook", "instagram"]} size="md" />Meta: Facebook Pages and Instagram</span>,
              meta: <StateLine state={meta} />,
              content: (
                <div className="growth-stack">
                  <p className="growth-muted">The company&apos;s own Business app, with Facebook Login for Business.</p>
                  <ol className="growth-steps-list">
                    <li>In Meta for Developers, in your business portfolio, create an app of the Business type.</li>
                    <li>Add Facebook Login for Business, with a configuration asking for pages_show_list, pages_read_engagement, pages_manage_posts, read_insights, instagram_basic, instagram_content_publish and instagram_manage_insights.</li>
                    <li>Add the redirect address below to the login product&apos;s valid OAuth redirect addresses.</li>
                    <li>Under Basic settings, give your privacy policy address, an icon, and your data deletion instructions address.</li>
                    <li>Under App roles, give each person who will connect a Page a role on the app.</li>
                    <li>Link your Instagram professional account to your Facebook Page, then paste the app&apos;s id, secret and configuration id here.</li>
                  </ol>
                  {unreachable ? (
                    <Alert tone="warning" title="Instagram cannot post from this server">
                      {unreachable}
                    </Alert>
                  ) : null}
                  <CopyField label="Redirect address" value={callbackUrl("meta")} />
                  <AppForm slot="meta" state={meta} idLabel="App ID" secretLabel="App secret" configLabel="Login configuration ID" {...actions} />
                </div>
              ),
            },
          ]}
        />
      </SettingsSection>
    </>
  );
}

function ServiceBody({ id, services }: { id: ServiceId; services: Awaited<ReturnType<typeof serviceState>> }) {
  const s = SERVICES[id];
  const reach = reachWords(id, (n) => NETWORKS[n].label);
  const chosen = services.chosen === id;
  const leaving = !chosen && services.chosen && services.accounts[services.chosen] ? { name: SERVICES[services.chosen].name, count: services.accounts[services.chosen] } : null;
  return (
    <div className="growth-stack">
      {chosen && services.practice ? <p className="growth-record-sentence growth-muted">{services.practice === "on" ? PRACTICE_SERVICE_LINE : PRACTICE_SERVICE_OFF}</p> : null}
      <NetworkMarks channels={networksOf(id).filter((n) => !reachOf(id, n)?.gap)} size="lg" />
      <p className="growth-record-sentence">
        <strong>Posts to</strong> {reach.posts}.{reach.cannot ? ` ${reach.cannot}.` : ""}
      </p>
      {SERVICE_GAPS[id].map((g) => (
        <p key={g} className="growth-record-sentence growth-muted">
          {g}
        </p>
      ))}
      {s.ownApp ? <p className="growth-record-sentence growth-muted">{s.ownApp}</p> : null}
      <p className="growth-record-sentence growth-muted">
        <strong>People&apos;s own accounts:</strong> {s.ownAccounts}
      </p>
      {chosen ? <p className="growth-record-sentence growth-muted">{services.accounts[id] === 1 ? "1 account is added through it." : `${services.accounts[id]} accounts are added through it.`} Add more on Social accounts.</p> : null}
      <p className="growth-record-sentence">
        <Link href={s.site} external>
          {s.name}&apos;s site
        </Link>
      </p>
      <ServiceForm service={id} name={s.name} chosen={chosen} set={chosen && services.app.set} accounts={chosen ? services.accounts[id] : 0} leaving={leaving} choose={chooseServiceAction} clear={clearSocialClientAction} />
    </div>
  );
}

/** The one table of gaps is `lib/social/services.ts`. */
const SERVICE_GAPS = Object.fromEntries(SERVICE_IDS.map((id) => [id, networksOf(id).flatMap((n) => [reachOf(id, n)?.gap, reachOf(id, n)?.advice].filter((w): w is string => !!w))])) as Record<ServiceId, string[]>;
