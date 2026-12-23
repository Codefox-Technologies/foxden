import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Chip } from "@/packages/brand/react/controls";
import { CopyRow, Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { TimesIn } from "@/components/shell/TimesIn";
import { Alert } from "@/packages/brand/react/Notice";
import { AutoRefresh } from "@/packages/brand/react/AutoRefresh";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { InLink } from "@/components/results/revenue/InLink";
import { TrackingAsk } from "@/components/results/revenue/TrackingAsk";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { QUIET_DAYS, siteHealth, trackedSiteSays } from "@/lib/revenue/health";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { getTrackedSite, SITE_FLAGS, SITE_LIMITS, siteAskWords, type SiteFlag } from "@/lib/revenue/sites";
import { CHOICES_SNIPPET, CONSENT_CALL, EXTERNAL_ATTRIBUTE, MODE_WORDS, ONE_LINE, ON_YOUR_SITE_WORDS, PRIVACY_ADVICE, SITE_FLAG_WORDS } from "@/lib/revenue/words";
import { COUNTING_VISITORS } from "@/lib/analytics/words";
import { countryFileState } from "@/lib/analytics/geo-update";
import { CountryFileLine } from "@/components/analytics/CountryFileLine";
import { CollectSection } from "@/components/analytics/site/CollectSection";
import { AlertSection } from "@/components/analytics/site/AlertSection";
import { saveSpikeAlertAction } from "@/components/analytics/actions";
import { spikeOf } from "@/lib/analytics/alerts";
import { destinations } from "@/lib/db/schema";
import { ne } from "drizzle-orm";
import { answerTrackedSiteAskAction, archiveTrackedSiteAction, saveSiteFlagAction, turnOffTrackedSiteAction, updateTrackedSiteAction } from "../actions";
import { AddHost, RuleSwitch, SiteActions, SiteForm } from "../TrackingForms";
import "@/components/results/revenue/revenue.css";
import { HEAD } from "@/lib/brand/head";

export const metadata: Metadata = { title: "Tracked site" };
export const dynamic = "force-dynamic";

const MODE_TONE = { off: "neutral", count: "info", remember: "success" } as const;
const VISITOR_FLAGS: readonly SiteFlag[] = ["views_only", "no_countries", "regions", "devices_after_yes"];

export default async function TrackedSitePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePageUser();
  const db = getDb();
  const view = await getTrackedSite(db, id);
  if (!view) notFound();
  const { site } = view;
  const manager = canManage(user) && user.kind !== "agent";
  const archived = site.archivedAt !== null;
  const [health, rules, says, countryFile] = await Promise.all([siteHealth(db, site), getRevenueSettings(db), trackedSiteSays(db, site), countryFileState(db)]);
  return (
    <SettingsFrame
      user={user}
      current="tracking"
      title={site.name}
      actions={
        <div className="growth-actions">
          <Chip tone={archived ? "neutral" : MODE_TONE[site.mode]}>{archived ? "Archived" : MODE_WORDS[site.mode].label}</Chip>
          {manager && !archived ? <SiteActions name={site.name} live={site.mode !== "off"} turnOff={turnOffTrackedSiteAction.bind(null, site.id)} archive={archiveTrackedSiteAction.bind(null, site.id)} /> : null}
        </div>
      }
    >
      <SettingsSection
        id="site"
        titleHidden
        title={site.name}
        description={archived ? "Archived: it counts nothing now, and its counts are kept." : MODE_WORDS[site.mode].line}
      >
        <div className="growth-stack">
          <p className="growth-muted">
            <InLink href="/settings/tracking">Site tracking</InLink>
            {`: ${site.hosts.join(", ")}`}
          </p>
          {site.askedAt ? (
            <TrackingAsk
              asks="change tracking on this site"
              askedBy={view.askedByName ? { name: view.askedByName, agent: view.askedByAgent } : null}
              askedAt={site.askedAt}
              changes={siteAskWords(site)}
              note={site.askNote}
              release={manager ? { says, release: { shape: "form", act: answerTrackedSiteAskAction.bind(null, site.id, true, view.fingerprint ?? ""), fields: {} }, sendBack: { shape: "form", act: answerTrackedSiteAskAction.bind(null, site.id, false, ""), fields: {} }, reasonMax: SITE_LIMITS.reason, stays: "The site stays as it is." } : null}
            />
          ) : null}
          {site.sentBackNote && !site.askedAt ? (
            <Alert tone="warning" title="A change was sent back">
              {site.sentBackNote}
            </Alert>
          ) : null}
        </div>
      </SettingsSection>

      <SettingsSection id="line" title="How it reaches your site" description={ONE_LINE}>
        <div className="growth-stack">
          <p>
            <InLink href="/sites">See the line and where to paste it</InLink>
          </p>
          {health.onYourSite.map(({ host, sites }) =>
            sites.some((s) => s.live) ? (
              <p key={host} className="growth-muted">
                {`Counted on ${host} through `}
                {sites
                  .filter((s) => s.live)
                  .map((s, i) => (
                    <span key={s.id}>
                      {i ? ", " : ""}
                      <InLink href={`/sites/${s.id}`}>{s.name === host ? "its site's line" : s.name}</InLink>
                    </span>
                  ))}
                .
              </p>
            ) : (
              <Alert key={host} tone="warning" title={`Nothing is counted on ${host}`} action={<InLink href="/sites">See the line</InLink>}>
                {ON_YOUR_SITE_WORDS.missing(host)}
              </Alert>
            ),
          )}
          {site.mode !== "off" && !archived && health.onYourSite.some((h) => h.sites.some((s) => s.live)) ? <p className="growth-muted">{ON_YOUR_SITE_WORDS.recopy}</p> : null}
          <CopyRow label="Privacy choices" hint="Put this link anywhere on your site, such as its footer: it lets a visitor change their answer at any time." value={CHOICES_SNIPPET} />
          <CopyRow label="A consent tool of your own" hint={`If your site already asks with a consent tool, add ${EXTERNAL_ATTRIBUTE} to the line, and have the tool call this with true or false. ${HEAD.name}'s card is then never drawn.`} value={CONSENT_CALL} />
        </div>
      </SettingsSection>

      <SettingsSection id="working" title="Check it is working" description={`What ${HEAD.name} heard from the site in the last ten minutes, refreshed while you look.`}>
        <div className="growth-stack">
          <AutoRefresh everyMs={5_000} active={!archived && site.mode !== "off"} />
          <p>
            {health.lastHeardAt ? (
              <>
                Last heard <LocalTime at={health.lastHeardAt.toISOString()} format="relative" />
                {health.lastHeardHost ? `, from ${health.lastHeardHost}.` : "."}
              </>
            ) : (
              "Nothing heard yet."
            )}
          </p>
          {health.quiet ? (
            <Alert tone="warning" title={health.lastHeardAt ? `Nothing heard from ${site.hosts[0]} for ${QUIET_DAYS} days` : `Nothing heard from ${site.hosts[0]} yet`}>
              {ON_YOUR_SITE_WORDS.quiet(health.missing)}
            </Alert>
          ) : null}
          {site.mode === "remember" && !rules.privacyUrl ? (
            <Alert tone="info" title="No privacy notice yet">
              {PRIVACY_ADVICE}
            </Alert>
          ) : null}
          {health.foreignHosts.map((host) => (
            <div key={host} className="growth-rv-rule">
              <span>{`Seen on ${host}: counts from it are dropped.`}</span>
              {manager && !archived ? <AddHost host={host} hosts={site.hosts} action={updateTrackedSiteAction.bind(null, site.id)} /> : null}
            </div>
          ))}
          {health.events.length || health.drops.length ? (
            <>
            <Table embedded caption="The last events and drops" density="compact" stack>
              <THead>
                <Tr>
                  <Th>When</Th>
                  <Th>Page</Th>
                  <Th>What happened</Th>
                </Tr>
              </THead>
              <TBody>
                {[...health.events.map((e) => ({ at: e.at, page: `${e.host}${e.path}`, what: e.name ? `Action counted: ${e.name}` : "Counted" })), ...health.drops.map((d) => ({ at: d.at, page: d.path ?? "", what: `Not counted: ${d.words.toLowerCase()}` }))]
                  .sort((a, b) => b.at.getTime() - a.at.getTime())
                  .slice(0, 20)
                  .map((row, i) => (
                    <Tr key={`${row.at.getTime()}-${i}`}>
                      <Td label="When">
                        <LocalTime at={row.at.toISOString()} format="time" zone={false} />
                      </Td>
                      <Td label="Page">{row.page || <span className="growth-muted">None</span>}</Td>
                      <Td label="What happened">{row.what}</Td>
                    </Tr>
                  ))}
              </TBody>
            </Table>
            <TimesIn />
            </>
          ) : (
            <p className="growth-muted">Nothing in the last ten minutes. Open a page of your site in another tab and it shows here.</p>
          )}
          {health.dropsByReason.length ? (
            <Facts columns={1} items={health.dropsByReason.map((d) => ({ label: d.words, value: `${d.dropped.toLocaleString("en-GB")} not counted in the last 7 days` }))} />
          ) : null}
          <p className="growth-muted">{`Events not counted yesterday because the server was too busy: ${health.busyYesterday.toLocaleString("en-GB")}.`}</p>
          {health.busyActionsYesterday ? <p className="growth-muted">{`${health.busyActionsYesterday.toLocaleString("en-GB")} actions were not counted yesterday: the server was busy.`}</p> : null}
          {health.busyReportsYesterday ? <p className="growth-muted">{`${health.busyReportsYesterday.toLocaleString("en-GB")} time-on-page reports were not counted yesterday: the server was busy.`}</p> : null}
        </div>
      </SettingsSection>

      <SettingsSection id="addresses" title="Addresses and mode" description="A raise an assistant asks for waits for you; a person's change applies at once.">
        {manager && !archived ? (
          <SiteForm action={updateTrackedSiteAction.bind(null, site.id)} hosts={site.hosts} cookieDomain={site.cookieDomain} mode={site.mode} readOnly={false} />
        ) : (
          <Facts
            columns={1}
            items={[
              { label: "Addresses", value: site.hosts.join(", ") },
              { label: "Cookie domain", value: site.cookieDomain ?? "Each address its own" },
              { label: "Mode", value: MODE_WORDS[site.mode].label },
            ]}
          />
        )}
      </SettingsSection>

      <SettingsSection id="visitors" title="Counting visitors" description={COUNTING_VISITORS.line}>
        <div className="growth-stack">
          <p className="growth-muted">{COUNTING_VISITORS.code}</p>
          {VISITOR_FLAGS.map((key) => (
            <RuleSwitch
              key={key}
              name={key}
              label={SITE_FLAG_WORDS[key].label}
              description={site[SITE_FLAGS[key].column] ? SITE_FLAG_WORDS[key].on : SITE_FLAG_WORDS[key].off}
              checked={site[SITE_FLAGS[key].column]}
              save={saveSiteFlagAction.bind(null, site.id)}
              readOnly={!manager || archived}
            />
          ))}
          <CountryFileLine file={countryFile} manager={manager} />
        </div>
      </SettingsSection>

      <CollectSection site={site} manager={manager} />
      <AlertSection
        alert={spikeOf(site.spikeAlert)}
        save={saveSpikeAlertAction.bind(null, site.id)}
        channels={(await db.select({ id: destinations.id, name: destinations.name }).from(destinations).where(ne(destinations.state, "off"))).map((d) => ({ value: d.id, label: d.name }))}
        manager={manager && !archived}
        viewsOnly={site.viewsOnly}
      />

      <SettingsSection id="rules" title="This site's rules" description={`Off is what the leading tools do. Turn one on where your own rules ask for it.`}>
        <div className="growth-stack">
          {(Object.keys(SITE_FLAGS) as SiteFlag[]).filter((key) => !VISITOR_FLAGS.includes(key)).map((key) => (
            <RuleSwitch
              key={key}
              name={key}
              label={SITE_FLAG_WORDS[key].label}
              description={site[SITE_FLAGS[key].column] ? SITE_FLAG_WORDS[key].on : SITE_FLAG_WORDS[key].off}
              checked={site[SITE_FLAGS[key].column]}
              save={saveSiteFlagAction.bind(null, site.id)}
              readOnly={!manager || archived}
            />
          ))}
        </div>
      </SettingsSection>
    </SettingsFrame>
  );
}
