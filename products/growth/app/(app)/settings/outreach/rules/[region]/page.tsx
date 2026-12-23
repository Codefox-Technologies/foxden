import type { Metadata } from "next";
import NextLink from "next/link";
import { notFound } from "next/navigation";
import { Facts } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/components/settings/Section";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { TimesInTimeline } from "@/components/shell/TimesInTimeline";
import { NoteCheckedForm, RuleChangeForm, TurnOffRule } from "@/components/outbound/RulesForms";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { RULE_REGION } from "@/lib/outbound/rules/schema";
import { getRule, ruleFor, ruleVersions } from "@/lib/outbound/rules/store";
import {
  RULE_CARRY_WORDS,
  RULE_KIND_WORDS,
  RULE_PAGE,
  RULE_PARTS,
  RULES_COPY,
  regionName,
} from "@/lib/outbound/words";
import { changeRuleAction, noteCheckedAction, turnOffRuleAction } from "../actions";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ region: string }> }): Promise<Metadata> {
  const { region } = await params;
  return { title: `${regionName(decodeURIComponent(region).toUpperCase())} rule` };
}

const carry = (on: boolean, words: string) => (on ? words : null);

/**
 * Loosening a rule is a manager's here; the store refuses it through a tool. Turn off is never for the
 * default.
 */
export default async function RegionRulePage({ params }: { params: Promise<{ region: string }> }) {
  const { region: raw } = await params;
  const region = decodeURIComponent(raw).toUpperCase();
  if (!RULE_REGION.test(region)) notFound();
  const user = await requirePageUser();
  const db = getDb();
  const manager = canManage(user) && user.kind !== "agent";
  const row = await getRule(db, region);
  if (!row) {
    const applies = await ruleFor(db, region);
    return (
      <SettingsFrame user={user} current="outreach" title={regionName(region)}>
        <SettingsSection id="rule-none" titleHidden title={regionName(region)} description={RULES_COPY.notOn(region)}>
          <p className="growth-muted">
            {RULE_PAGE.appliesNow(region)}{" "}
            <Link asChild>
              <NextLink href={`/settings/outreach/rules/${encodeURIComponent(applies.region)}`}>{regionName(applies.region)}</NextLink>
            </Link>
            .
          </p>
        </SettingsSection>
      </SettingsFrame>
    );
  }
  const versions = await ruleVersions(db, region);
  const e = row.rule.electronic;
  const carried = [
    carry(row.rule.must_carry.postal_address, RULE_CARRY_WORDS.postal_address!),
    carry(row.rule.must_carry.contact_details, RULE_CARRY_WORDS.contact_details!),
    carry(row.rule.must_carry.source_line, RULE_CARRY_WORDS.source_line!),
    carry(row.rule.must_carry.objection_line, RULE_CARRY_WORDS.objection_line!),
    carry(row.rule.must_carry.privacy_link, RULE_CARRY_WORDS.privacy_link!),
    row.rule.must_carry.ad_notice ? `${RULE_CARRY_WORDS.ad_notice}: ${row.rule.must_carry.ad_notice}` : null,
    row.rule.must_carry.consent_ask ? `${RULE_CARRY_WORDS.consent_ask}: ${row.rule.must_carry.consent_ask}` : null,
  ].filter((x): x is string => x !== null);
  return (
    <SettingsFrame user={user} current="outreach" title={regionName(region)}>
      <SettingsSection id="rule-words" titleHidden title={regionName(region)} description={row.rule.words}>
        <div className="growth-stack">
          <Facts
            columns={1}
            items={[
              ...(manager ? [] : [
              { label: RULE_PARTS.cold_named, value: RULE_KIND_WORDS[e.cold_named]! },
              { label: RULE_PARTS.cold_role, value: RULE_KIND_WORDS[e.cold_role]! },
              { label: RULE_PARTS.cold_individual, value: RULE_KIND_WORDS[e.cold_individual]! },
              { label: RULE_PARTS.unknown_subscriber, value: e.unknown_subscriber === "as_individual" ? RULE_PARTS.as_individual : RULE_PARTS.as_corporate },
              { label: RULE_PARTS.customer, value: e.customer === "allowed" ? RULE_PARTS.allowed : RULE_PARTS.not_allowed },
              { label: RULE_PARTS.enquired_months, value: e.enquired_months === null ? RULE_PARTS.no_limit : RULE_PARTS.months(e.enquired_months) },
              { label: RULE_PARTS.tracking, value: row.rule.tracking === "allowed" ? RULE_PARTS.tracking_allowed : RULE_PARTS.tracking_never },
              { label: RULE_PARTS.stop_days, value: String(row.rule.opt_out_days) },
              ]),
              ...(row.preset ? [{ label: "From", value: RULE_PAGE.presetFrom(row.preset) }] : []),
              ...(row.switchedOnAt && row.switchedOnBy ? [{ label: "On since", value: <>{RULE_PAGE.switchedOnBy(row.switchedOnBy)}, <LocalTime at={row.switchedOnAt.toISOString()} format="date" /></> }] : []),
              { label: "Last changed", value: <>{RULE_PAGE.changedBy(row.changedBy, row.changedVia)}, <LocalTime at={row.changedAt.toISOString()} format="date" /></> },
            ]}
          />
          {row.rule.citations.length > 0 ? (
            <ul className="growth-stack-tight">
              {row.rule.citations.map((c) => (
                <li key={c.url}>
                  <Link asChild>
                    <NextLink href={c.url} target="_blank" rel="noopener noreferrer">
                      {c.label}
                    </NextLink>
                  </Link>{" "}
                  <span className="growth-muted">
                    (<LocalTime at={`${c.read}T00:00:00Z`} format="date" />)
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="growth-muted">{RULE_PAGE.theRecord}: {row.checkedAt && row.checkedBy ? <>{RULE_PAGE.checkedBy(row.checkedBy)}, <LocalTime at={row.checkedAt.toISOString()} format="date" />{row.checkedNote ? `. ${row.checkedNote}` : ""}</> : "nobody has noted one"}</p>
        </div>
      </SettingsSection>
      {manager ? (
        <>
          <SettingsSection id="rule-change" title={RULE_PAGE.changeTitle} description={RULE_PAGE.changeLine}>
            <RuleChangeForm rule={row.rule} save={changeRuleAction} />
          </SettingsSection>
          <SettingsSection id="rule-note" title={RULE_PAGE.noteTitle}>
            <NoteCheckedForm save={noteCheckedAction} />
          </SettingsSection>
          {region !== "*" ? (
            <SettingsSection id="rule-off" title={RULE_PAGE.turnOffTitle} description={RULE_PAGE.turnOffLine(region)}>
              <TurnOffRule region={region} turnOff={turnOffRuleAction} />
            </SettingsSection>
          ) : null}
        </>
      ) : (
        <p className="growth-muted">{RULES_COPY.manage}</p>
      )}
      <SettingsSection id="rule-history" title={RULE_PAGE.history} description={RULE_PAGE.historyLine}>
        <TimesInTimeline
          groupBy="day"
          events={versions.map((v) => ({
            key: v.id,
            at: v.changedAt,
            title: `${RULE_PAGE.version} ${v.version} ${RULE_PAGE.via[v.changedVia]}${v.endedAt ? ` (${RULE_PAGE.ended} ${new Date(v.endedAt).toISOString().slice(0, 10)})` : ""}`,
            by: v.changedBy ?? RULE_PAGE.changedBy(null, v.changedVia),
            machine: !v.changedBy,
            children: v.rule.words,
          }))}
        />
      </SettingsSection>
    </SettingsFrame>
  );
}
