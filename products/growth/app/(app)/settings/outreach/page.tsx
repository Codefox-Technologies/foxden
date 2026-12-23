import type { Metadata } from "next";
import { cookies } from "next/headers";
import NextLink from "next/link";
import { textParam } from "@codefox/shared/list/params.ts";
import { Chip } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Link } from "@/packages/brand/react/Link";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { ServiceName } from "@/components/settings/ServiceName";
import { MoreAbout } from "@/components/shell/MoreAbout";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { DomainRowActions, AddDomainForm, SelectorForm } from "@/components/outbound/DomainControls";
import { SwitchOnPreset } from "@/components/outbound/RulesForms";
import { MailboxRowActions } from "@/components/outbound/MailboxControls";
import { OutreachDomainChecks } from "@/components/outbound/OutreachDomainChecks";
import { PaceForm } from "@/components/outbound/PaceForm";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { companyName } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { listOutreachDomains } from "@/lib/outbound/domains";
import { listOutreachMailboxes } from "@/lib/outbound/mailboxes";
import { getOutreachSettings } from "@/lib/outbound/settings";
import { OUTREACH_SETTINGS_WORDS } from "@/lib/outbound/mail-words";
import { SAID_COOKIE } from "@/lib/outbound/mail/oauth-connect";
import { presetList } from "@/lib/outbound/rules/presets";
import { listRules } from "@/lib/outbound/rules/store";
import { regionName, RULE_PAGE, RULES_COPY } from "@/lib/outbound/words";
import { settingsPage } from "@/lib/settings/pages";
import { addDomainAction, checkDomainAction, checkDomainSelectorAction, removeDomainAction, setPaceAction } from "./actions";
import { ConnectMailbox } from "./ConnectMailbox";
import { applyPresetAction } from "./rules/actions";
import { pauseMailboxAction, resumeMailboxAction } from "./mailboxes/[id]/actions";

export const metadata: Metadata = { title: "Outreach" };
export const dynamic = "force-dynamic";

const DOMAIN_STATUS: Readonly<Record<string, { label: string; tone: "success" | "warning" | "neutral" }>> = {
  passing: { label: "Passing", tone: "success" },
  failing: { label: "Not passing", tone: "warning" },
  unchecked: { label: "Not checked", tone: "neutral" },
};

const MAILBOX_STATE: Readonly<Record<string, { label: string; tone: "success" | "warning" | "neutral" | "danger" }>> = {
  connecting: { label: "Connecting", tone: "neutral" },
  active: { label: "Active", tone: "success" },
  paused: { label: "Paused", tone: "warning" },
  disconnected: { label: "Disconnected", tone: "danger" },
};

const PROVIDER: Readonly<Record<string, string>> = { google: "Google", microsoft: "Microsoft", smtp: "Another mail service", practice: "Practice" };

export default async function OutreachSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const page = settingsPage("outreach");
  const manager = canManage(user) && user.kind !== "agent";
  const [query, domains, mailboxes, settings, rules, company] = await Promise.all([searchParams, listOutreachDomains(getDb()), listOutreachMailboxes(getDb()), getOutreachSettings(getDb()), listRules(getDb()), companyName(getDb())]);
  const presets = presetList(company).filter((p) => !rules.some((r) => r.region === p.region));
  const passing = domains.filter((d) => d.status === "passing");
  const refused = textParam(query.result) === "failed" ? decodeURIComponent((await cookies()).get(SAID_COOKIE)?.value ?? "") : "";

  return (
    <SettingsFrame user={user} current="outreach">
      {refused ? (
        <Alert tone="danger" title="The mailbox was not connected">
          {refused}
        </Alert>
      ) : null}
      <SettingsSection id="domains" title="Outreach domains" description={`The domains bought for cold mail, ${OUTREACH_SETTINGS_WORDS.neverOwn}. Each is checked every day: it must take replies (MX) and pass SPF, DKIM and DMARC.`}>
        <div className="growth-stack">
        {domains.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="No outreach domain yet"
            hint={manager ? `Add the domain you bought for outreach. ${OUTREACH_SETTINGS_WORDS.noWarmUp}` : `A person who can manage adds the domain the company bought for outreach.`}
          />
        ) : (
          <SettingItems label="Outreach domains">
            {domains.map((d) => (
              <SettingItem
                key={d.id}
                title={d.domain}
                sub={
                  d.checkedAt ? (
                    <>
                      Checked <LocalTime at={d.checkedAt.toISOString()} format="relative" />
                      {d.dkimSelector ? `, signed as ${d.dkimSelector}._domainkey` : ""}
                      {d.mailboxes > 0 ? `, ${d.mailboxes === 1 ? "1 mailbox" : `${d.mailboxes} mailboxes`}` : ""}
                    </>
                  ) : (
                    "Not checked yet"
                  )
                }
                aside={<Chip tone={DOMAIN_STATUS[d.status]!.tone}>{DOMAIN_STATUS[d.status]!.label}</Chip>}
                actions={<DomainRowActions menu={{ domain: d.domain, manager, check: checkDomainAction.bind(null, d.id), remove: removeDomainAction.bind(null, d.id) }} />}
              >
                {d.checks ? <OutreachDomainChecks checks={d.checks} /> : d.checkedAt ? null : <p className="growth-muted">This domain has not been checked yet. Press Check again.</p>}
                {manager && d.checks && d.checks.dkim.state !== "pass" && !d.dkimSelector ? (
                  <SelectorForm check={checkDomainSelectorAction.bind(null, d.id)} />
                ) : null}
              </SettingItem>
            ))}
          </SettingItems>
        )}
        {manager ? (
          domains.length === 0 ? (
            <AddDomainForm add={addDomainAction} primary />
          ) : (
            <MoreAbout title="Add a domain">
              <AddDomainForm add={addDomainAction} primary={false} />
            </MoreAbout>
          )
        ) : null}
        </div>
      </SettingsSection>

      <SettingsSection
        id="mailboxes"
        title="Mailboxes"
        description={`A member's own mailbox on an outreach domain that passes its checks. ${OUTREACH_SETTINGS_WORDS.separateAccount}`}
        actions={
          passing.length > 0 ? <ConnectMailbox user={user} manager={manager} domains={passing.map((d) => d.domain)} primary={mailboxes.length === 0} /> : undefined
        }
      >
        {mailboxes.length === 0 ? (
          <EmptyState
            headingLevel={3}
            title="No mailbox yet"
            hint="Connect one on an outreach domain that passes its checks. Its daily limit starts low and rises week by week."
          />
        ) : (
          <SettingItems label="Outreach mailboxes">
            {mailboxes.map((m) => (
              <SettingItem
                key={m.id}
                title={
                  <Link asChild>
                    <NextLink href={`/settings/outreach/mailboxes/${m.id}`}>
                      <ServiceName service={m.provider} fallback="mail">
                        {m.address}
                      </ServiceName>
                    </NextLink>
                  </Link>
                }
                sub={`${m.ownerName ?? "A member"}, ${PROVIDER[m.provider] ?? "a mailbox"}. ${m.rampWords}${m.pausedWords ? `. ${m.pausedWords}` : ""}`}
                aside={<Chip tone={MAILBOX_STATE[m.state]!.tone}>{MAILBOX_STATE[m.state]!.label}</Chip>}
                actions={
                  <MailboxRowActions
                    menu={{
                      address: m.address,
                      manager,
                      paused: m.state === "paused",
                      pause: pauseMailboxAction.bind(null, m.id),
                      resume: resumeMailboxAction.bind(null, m.id),
                    }}
                  />
                }
              >
                {m.today.sent > 0 ? <Meter value={m.today.sent} max={Math.max(m.today.cap, 1)} label="Sent today" aria-valuetext={`${m.today.sent} of ${m.today.cap} sends today`} /> : null}
              </SettingItem>
            ))}
          </SettingItems>
        )}
        <p className="growth-muted growth-measure growth-after-list">{OUTREACH_SETTINGS_WORDS.noWarmUp}</p>
      </SettingsSection>

      <SettingsSection id="rules" title="Rules by country" description={RULE_PAGE.yourRulesLine}>
        <List label="Rules by country">
          {rules.map((r) => (
            <ListItem
              key={r.region}
              title={r.region === "*" ? RULE_PAGE.everywhere : regionName(r.region)}
              sub={r.rule.words}
              meta={r.checkedAt && r.checkedBy ? <>{RULE_PAGE.checkedBy(r.checkedBy)}, <LocalTime at={r.checkedAt.toISOString()} format="date" /></> : null}
              asChild
            >
              <NextLink href={`/settings/outreach/rules/${encodeURIComponent(r.region)}`} />
            </ListItem>
          ))}
        </List>
        {presets.length ? (
          <MoreAbout title={RULE_PAGE.presets}>
            <div className="growth-stack">
              <p className="growth-muted">{RULES_COPY.presetsLine}</p>
              {presets.map((p) => (
                <div key={p.region} className="growth-stack-tight">
                  <p>
                    <strong>{regionName(p.region)}</strong>
                  </p>
                  <p className="growth-muted">{p.words}</p>
                  <p className="growth-muted">
                    {"Sources: "}
                    {p.citations.map((c, i) => (
                      <span key={c.url}>
                        {i > 0 ? ", " : null}
                        <Link href={c.url} external>
                          {c.label}
                        </Link>
                      </span>
                    ))}
                  </p>
                  {manager ? <SwitchOnPreset region={p.region} switchOn={applyPresetAction} /> : null}
                </div>
              ))}
            </div>
          </MoreAbout>
        ) : null}
      </SettingsSection>

      <SettingsSection id="pace" title="Limits and pace" description={page.blurb}>
        {manager ? (
          <PaceForm settings={settings} save={setPaceAction} />
        ) : (
          <p className="growth-muted">{`A person who can manage ${page.label} sets the ramp, the gap and the window.`}</p>
        )}
        <p className="growth-muted growth-measure growth-after-list">{OUTREACH_SETTINGS_WORDS.ours}</p>
      </SettingsSection>

    </SettingsFrame>
  );
}
